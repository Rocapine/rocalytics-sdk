// RocalyticsFlags: fetch the app's rules file, keep it, evaluate flags on the device, send $exposure.

import { safeDiagnostics, type DiagnosticHandler } from "../core/diagnostics";
import type { KeyValueStorage } from "../core/storage";
import { systemClock, systemTimers, type Clock, type Timers } from "../core/time";
import { deviceAttributes } from "./attributes";
import { DEFAULT_VARIANT, type FlagDeviceContext, type FlagEvaluation, type FlagRules, type RulesFile } from "./contract";
import { evaluate } from "./evaluate";
import { fetchRules, readStored, writeStored, type FlagsFetch, type StoredRules } from "./store";

/** The edge worker that serves rules files (Rocapine/rocalytics-api edge/). */
export const ROCALYTICS_FLAGS_BASE = "https://flags.rocapine.io";

/** What flags need from the Rocalytics client. `RocalyticsClient` fits as is. */
export interface FlagsHost {
  /** The install's id, the unit flags bucket on. Read once `flagContext` resolves. */
  readonly rocaId: string | null;
  /** Device facts; resolves once the roca id is known, null when the client is inert. */
  flagContext(): Promise<FlagDeviceContext | null>;
  /** The attestation header, sent with the rules request when there is one. */
  attestHeaders?(): Promise<Record<string, string>>;
}

/** Where `$exposure` goes: product analytics (`createAnalytics`) fits as is. */
export interface FlagsAnalytics {
  track(name: string, properties?: Record<string, unknown>): void;
  /** Read for the `signed_in` filter. */
  getUserId?(): string | null;
}

/** react-native's `AppState` fits as is. */
export interface AppStateLike {
  addEventListener(type: "change", listener: (state: string) => void): { remove(): void } | undefined;
}

export interface RocalyticsFlagsOptions {
  /** Sends `$exposure`. Without it flags work and send nothing. */
  analytics?: FlagsAnalytics;
  /** Keeps the last good rules file for the next launch (offline included). AsyncStorage fits as is. */
  storage?: KeyValueStorage;
  /** Default `rocalytics.flags.v1.<app id>`. */
  storageKey?: string;
  /** Default `https://flags.rocapine.io`. */
  baseUrl?: string;
  /** Defaults to the global `fetch`. */
  fetch?: FlagsFetch;
  /** How long `ready` waits for the first fetch. Default 2000 ms. */
  readyTimeoutMs?: number;
  /** Least time between two fetches. Default 5 minutes. */
  refreshIntervalMs?: number;
  /** Refetches on each return to the foreground (rate-limited by `refreshIntervalMs`). Pass react-native's `AppState`. */
  appState?: AppStateLike;
  /** Dev builds only: flag key -> variant key, or a raw value. Sends no `$exposure`. */
  overrides?: Record<string, unknown>;
  clock?: Clock;
  timers?: Timers;
  onDiagnostic?: DiagnosticHandler;
}

type JsonType = "null" | "array" | "object" | "string" | "number" | "boolean" | "other";
const jsonType = (v: unknown): JsonType => {
  if (v === null) return "null";
  if (Array.isArray(v)) return "array";
  const t = typeof v;
  return t === "object" || t === "string" || t === "number" || t === "boolean" ? t : "other";
};
const has = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * Feature flags, evaluated on the device from the app's rules file (written in Lens).
 *
 * `ready` resolves once the first fetch answers, or with the stored file after `readyTimeoutMs`,
 * and never rejects. The file in hand then decides every flag for the session, so a screen never
 * changes under the user. A file fetched later is stored for the next launch, except that a flag
 * turned Off switches to control at once and fires `onChange` (the kill switch).
 */
export class RocalyticsFlags {
  readonly ready: Promise<void>;

  private readonly options: RocalyticsFlagsOptions;
  private readonly clock: Clock;
  private readonly timers: Timers;
  private readonly report: DiagnosticHandler;
  private unit: string | null = null;
  private context: FlagDeviceContext | null = null;
  private storageKey: string | null = null;
  private latest: StoredRules | null = null;
  private snapshot: RulesFile | null = null;
  private started = false;
  private lastFetch = -Infinity;
  private fetching: Promise<void> | null = null;
  private custom: Record<string, string | number | boolean> = {};
  private readonly listeners = new Set<() => void>();
  private readonly exposed = new Set<string>();
  private readonly mismatched = new Set<string>();
  private changes = 0;
  private subscription: { remove(): void } | undefined;
  private disposed = false;

  constructor(private readonly host: FlagsHost, options: RocalyticsFlagsOptions = {}) {
    this.options = options;
    this.clock = options.clock ?? systemClock;
    this.timers = options.timers ?? systemTimers;
    this.report = safeDiagnostics(options.onDiagnostic);
    const timeoutMs = options.readyTimeoutMs ?? 2000;
    const start = this.start();
    this.ready = new Promise<void>((resolve) => {
      const timer = this.timers.setTimeout(resolve, timeoutMs);
      void start.finally(() => {
        this.timers.clearTimeout(timer);
        resolve();
      });
    }).then(() => {
      this.snapshot = this.latest?.file ?? null;
      this.started = true;
    });
    try {
      this.subscription = options.appState?.addEventListener("change", (state) => {
        if (state === "active") void this.refresh();
      });
    } catch {
      this.subscription = undefined;
    }
  }

  /**
   * The flag's value for this install, or `defaultValue` when there is no rules file, the flag is
   * not in it, the value's JSON type differs from `defaultValue`'s, or `ready` has not resolved.
   * Synchronous, never throws. The first read of each flag and variant in a session sends `$exposure`.
   */
  get<T>(key: string, defaultValue: T): T {
    try {
      const overrides = this.options.overrides;
      if (overrides && has(overrides, key)) return this.typed(key, this.overrideValue(key, overrides[key]), defaultValue, false);
      if (!this.started || !this.unit) return defaultValue;
      const ev = evaluate(this.snapshot, key, this.unit, this.attributes());
      if (ev.variant === null) {
        this.expose(key, ev);
        return defaultValue;
      }
      if (jsonType(ev.value) !== jsonType(defaultValue)) return this.typed(key, ev.value, defaultValue, true);
      this.expose(key, ev);
      return ev.value as T;
    } catch {
      return defaultValue;
    }
  }

  /** Values for `custom.<name>` filters. Merged into what was set before; `null` removes one. */
  setAttributes(attributes: Record<string, string | number | boolean | null>): void {
    for (const [name, value] of Object.entries(attributes)) {
      if (value === null) delete this.custom[name];
      else if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") this.custom[name] = value;
    }
  }

  /** Called when a flag is turned Off mid-session. Returns the unsubscribe function. */
  onChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  }

  /** Raised on every mid-session change; what `useFlag` subscribes to. */
  get version(): number {
    return this.changes;
  }

  /** The rules file revision deciding this session's values, null without one. */
  get rulesRevision(): number | null {
    return this.snapshot?.revision ?? null;
  }

  /** Fetches the rules file now, unless one was fetched within `refreshIntervalMs`. Never rejects. */
  refresh(): Promise<void> {
    if (this.disposed || !this.unit || !this.context?.appId) return Promise.resolve();
    if (this.fetching) return this.fetching;
    const interval = this.options.refreshIntervalMs ?? 5 * 60_000;
    if (this.clock.now() - this.lastFetch < interval) return Promise.resolve();
    this.lastFetch = this.clock.now();
    this.fetching = this.fetchOnce().finally(() => {
      this.fetching = null;
    });
    return this.fetching;
  }

  /** Stops listening to the foreground. */
  dispose(): void {
    this.disposed = true;
    this.subscription?.remove();
    this.listeners.clear();
  }

  // --- internals --------------------------------------------------------------

  private async start(): Promise<void> {
    try {
      this.context = await this.host.flagContext();
      this.unit = this.host.rocaId;
    } catch (error) {
      this.report({ code: "flags-inert", message: `the client gave no device context: ${String(error)}` });
      return;
    }
    if (!this.unit || !this.context?.appId) {
      this.report({ code: "flags-inert", message: "the Rocalytics client is inert (no roca id or app id): every flag reads its code default" });
      return;
    }
    if (!this.options.storage) this.report({ code: "flags-no-storage", message: "no storage given: a launch without network reads code defaults" });
    this.storageKey = this.options.storageKey ?? `rocalytics.flags.v1.${this.context.appId}`;
    this.latest = await readStored(this.options.storage, this.storageKey, this.report);
    await this.refresh();
  }

  private async fetchOnce(): Promise<void> {
    const fetch = this.options.fetch ?? (globalThis as { fetch?: FlagsFetch }).fetch;
    if (!fetch) {
      this.report({ code: "flags-fetch-failed", message: "no fetch available" });
      return;
    }
    const headers: Record<string, string> = {};
    if (this.latest?.etag) headers["if-none-match"] = this.latest.etag;
    try {
      Object.assign(headers, (await this.host.attestHeaders?.()) ?? {});
    } catch {
      // the edge does not require it
    }
    const base = (this.options.baseUrl ?? ROCALYTICS_FLAGS_BASE).replace(/\/+$/, "");
    const url = `${base}/v1/flags/${encodeURIComponent(this.context!.appId!)}`;
    const outcome = await fetchRules(fetch, url, headers, this.report);
    if (outcome.kind !== "updated" || this.disposed) return;
    const file = outcome.stored.file;
    if (this.latest && file.revision < this.latest.file.revision) {
      this.report({ code: "flags-rules-older", message: `ignored rules revision ${file.revision}: revision ${this.latest.file.revision} is already stored` });
      return;
    }
    this.latest = outcome.stored;
    await writeStored(this.options.storage, this.storageKey!, outcome.stored, this.report);
    if (this.started) this.applyTurnedOff(file);
  }

  /** Mid-session, only a flag turned Off changes: it serves control at once. */
  private applyTurnedOff(file: RulesFile): void {
    const current = this.snapshot;
    if (!current) return;
    let flags: Record<string, FlagRules> | null = null;
    for (const [key, flag] of Object.entries(current.flags)) {
      const next = file.flags[key];
      if (flag.state === "on" && next?.state === "off") {
        flags = flags ?? { ...current.flags };
        flags[key] = next;
      }
    }
    if (!flags) return;
    this.snapshot = { ...current, flags };
    this.changes++;
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // a listener cannot break the others
      }
    }
  }

  private attributes() {
    let signedIn: boolean | null = null;
    try {
      if (this.options.analytics?.getUserId) signedIn = !!this.options.analytics.getUserId();
    } catch {
      signedIn = null;
    }
    return deviceAttributes(this.context, signedIn, this.custom, this.clock.now());
  }

  private overrideValue(key: string, override: unknown): unknown {
    const flag = this.snapshot?.flags[key] ?? this.latest?.file.flags[key];
    return typeof override === "string" && flag && has(flag.variants, override) ? flag.variants[override] : override;
  }

  /** `value` when its JSON type is `fallback`'s, else `fallback` (reported once per flag). */
  private typed<T>(key: string, value: unknown, fallback: T, fromRules: boolean): T {
    if (jsonType(value) === jsonType(fallback)) return value as T;
    if (!this.mismatched.has(key)) {
      this.mismatched.add(key);
      this.report({
        code: "flag_type_mismatch",
        message: `flag ${key}: ${fromRules ? "the variant's" : "the override's"} value is ${jsonType(value)}, the code default is ${jsonType(fallback)}; the default is used`,
      });
    }
    return fallback;
  }

  private expose(key: string, ev: FlagEvaluation): void {
    const analytics = this.options.analytics;
    if (!analytics) return;
    const variant = ev.variant ?? DEFAULT_VARIANT;
    const dedupe = `${key}\u0000${variant}`;
    if (this.exposed.has(dedupe)) return;
    this.exposed.add(dedupe);
    try {
      analytics.track("$exposure", {
        flag: key,
        variant,
        reason: ev.reason,
        audience: ev.audience,
        flag_revision: ev.flagRevision,
        rules_revision: this.snapshot?.revision ?? null,
      });
    } catch {
      // tracking never breaks a read
    }
  }
}
