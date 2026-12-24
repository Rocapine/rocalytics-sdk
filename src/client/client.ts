import { DEFAULT_ATTEST_WAIT_MS, INSTALL_ATTEST_WAIT_MS, createAttestTokenManager, type AttestBinding, type AttestTokenManager } from "../core/attest";
import { safeDiagnostics, type DiagnosticHandler } from "../core/diagnostics";
import type { SendMeta, SinkResult } from "../core/sink";
import { systemClock, systemTimers, type Clock, type Timers } from "../core/time";
import { secureStoreStorage, toAttestProvider } from "./attestProvider";
import type { OnboardingRunSnapshot } from "../onboarding/contract";
import { toOnboardingEventsBatch } from "../onboarding/events";
import { combineRouteResults, routesOf, type V2Route } from "./onboardingSink";
import type { PaywallPresentationSnapshot } from "../paywall/contract";
import { paywallIngestOutcome } from "./paywallSink";
import { loadExpoModules, type RocalyticsModules } from "./native";
import { rocalyticsOutcome, toOnboardingRunBody } from "./onboardingSink";
import {
  buildDemandScoreRequest,
  buildIdentifyRequest,
  buildInstallPingRequest,
  buildOnboardingEventsRequest,
  buildOnboardingResponseRequest,
  buildPaywallPresentationRequest,
  buildTrackRequest,
  ROCALYTICS_API_BASE,
  RocalyticsHttpError,
  sendRocalyticsRequest,
  withAuthorization,
  type FetchLike,
  type RequestContext,
  type RocalyticsRequest,
} from "./requests";
import type {
  AttestOptions,
  DemandScoreResult,
  DemandScoreSignals,
  DeviceContext,
  IdentifyParams,
  OnboardingMetadata,
  OnboardingStepAnswers,
  OnboardingStepResponse,
  PurchaseType,
  TrackEventName,
  TrackPurchaseParams,
} from "./types";
import type { FlagDeviceContext } from "../flags/contract";

// Every PurchaseType: a value from untyped code that is not one is not sent.
const PURCHASE_TYPES: readonly PurchaseType[] = ["upsell"];

/** SecureStore key of the device's roca id. */
export const ROCA_ID_KEY = "rocalytics-roca-id";
/**
 * The misspelled key the copied clients stored the id under. Read when the
 * corrected key is empty, copied to it, and never deleted.
 */
export const LEGACY_ROCA_ID_KEY = "rocalitics-roca-id";
/** SecureStore key that records the install event was sent. */
export const INSTALL_TRACKED_KEY = "rocadata-install-tracked";
/** A second install key one copied client used. Holding it also counts as "install already sent". */
export const LEGACY_INSTALL_TRACKED_KEYS = ["rocadata-install-tracked-4"];

// Delays between reads of a stored id that cannot be read; the last one repeats. Under the
// analytics flush interval (15 s), so an id readable again after an unlock is known by the next flush.
const IDENTITY_RETRY_MS = [1_000, 2_000, 4_000, 8_000, 10_000];

// What adoptRocaId accepts. Case-insensitive: the id comes from outside the SDK.
const ROCA_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RocalyticsClientOptions {
  /**
   * The native modules. By default the Expo modules and react-native are
   * loaded lazily when the client starts; when one is missing the client is
   * inert. Pass `null` to run inert on purpose, or your own implementation
   * (tests, a non-Expo host).
   */
  modules?: RocalyticsModules | null;
  /** Defaults to the global `fetch`, read on each request. */
  fetch?: FetchLike;
  /**
   * Host of attest, onboarding, paywall and demand score. Defaults to
   * `https://rocalytics-api.rocapine.io`. Set alone (a Supabase host), it also
   * receives `/functions/v1/track` and `/functions/v1/identify`, as before 0.15.
   */
  baseUrl?: string;
  /**
   * Host of `/functions/v1/track` and `/functions/v1/identify`. Defaults to the ingest worker,
   * `https://in.rocapine.io`, unless `baseUrl` is set alone.
   */
  ingestBaseUrl?: string;
  clock?: Clock;
  /** Receives why the client went inert, or why its start-up failed. Default: `console.warn`. */
  onDiagnostic?: DiagnosticHandler;
  /**
   * Whether start-up identifies the device with `{ idfv, android_id, locale }`.
   * Default `true`. Pass `false` when the host runs its own identify: start-up
   * then still reads or mints the roca id and sends `install` once, but sends
   * no identify. The host must then call `identify()` before anything that
   * needs the device's identity row, such as `sendOnboardingRun`, whose
   * endpoint answers 404 for a roca id that has never been identified.
   */
  identifyOnStart?: boolean;
  /**
   * Whether the `install` event is followed by a ping to the attribution
   * worker (`POST <attributionBaseUrl>/install`), which matches installs to ad
   * clicks. Default `true`; pass `false` to turn it off. Sent once, with the install; a failed ping is
   * reported as `install-ping-failed` and never retried.
   */
  installPing?: boolean;
  /** Defaults to `https://track.rocapi.ne`. */
  attributionBaseUrl?: string;
  /**
   * App attestation, used when the binary has `@expo/app-integrity` (an
   * optional peer dependency) on iOS or Android. The client then attests the
   * app once, caches the token in the secure store, and sends it as
   * `Authorization: Bearer <token>` on its rocalytics-api requests (not on
   * the attribution ping). A request waits at most `waitMs`, and only while
   * no token is cached; without one it goes out without the header.
   */
  attest?: AttestOptions;
  /** @internal The attestation's timers. Tests only. */
  timers?: Timers;
}

/** The fields of an analytics batch that `attestHeaders` matches the token against. */
type AttestBatch = { app_id?: string; platform?: string; events?: readonly { roca_id?: string | null }[] };

const intlOptions = () => Intl.DateTimeFormat().resolvedOptions();
const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The Rocalytics client. Create one per app, at startup: the constructor
 * starts it (reads or mints the device's roca id, identifies the device
 * unless `identifyOnStart` is `false`, sends `install` once per device), and
 * every method waits for that.
 *
 * Inert when it cannot run: a native module is missing from the binary, or
 * the stored id cannot be read. `ready` still resolves, `rocaId` stays null,
 * and every method resolves without sending anything, except
 * `getDemandScore`, which rejects because it has no value to return.
 *
 * A stored id that cannot be read is read again, on a timer and by every
 * method call: iOS refuses the read while the phone is locked, which is when
 * it may launch an app in the background. Once it is read, `rocaId` is set
 * and the rest of start-up (identify, install) runs.
 *
 * A method whose request gets a non-2xx answer rejects with
 * `[ROCALYTICS] <endpoint> failed: <status>`. No request, response or
 * purchase property is ever logged; only start-up problems are reported, to
 * `onDiagnostic` (default `console.warn`).
 */
export class RocalyticsClient {
  /**
   * The device's id, once `ready` resolves. Null while starting, and when inert. Read it when it
   * is needed instead of keeping a copy: it can be set after `ready`, once a failed read succeeds.
   */
  rocaId: string | null = null;
  /** Resolves once the client has started, or has gone inert. Never rejects. */
  readonly ready: Promise<void>;

  private native: RocalyticsModules | null = null;
  private deviceContext: DeviceContext | null = null;
  private onboardingMetadata: OnboardingMetadata | null = null;
  private onboardingResponses: OnboardingStepResponse[] = [];
  /** Runs whose `onboarding_completed` event was sent this session. */
  private readonly completionSent = new Set<string>();
  private readonly clock: Clock;
  private readonly report: DiagnosticHandler;
  private attest: AttestTokenManager | null = null;
  /** Resolves once the roca id is read or minted (or the client went inert), before identify and install. */
  private readonly identityKnown: Promise<void>;
  private markIdentityKnown!: () => void;
  private installTime: Promise<number | null> | null = null;
  /** The modules, while the stored id could not be read; null once it is, or when there are none. */
  private unread: RocalyticsModules | null = null;
  /** The retry in flight: the read and, when it succeeds, the rest of start-up. */
  private recovery: Promise<void> | null = null;
  private retries = 0;
  private retryTimer: unknown = null;

  constructor(private readonly options: RocalyticsClientOptions = {}) {
    this.clock = options.clock ?? systemClock;
    this.report = safeDiagnostics(options.onDiagnostic);
    this.identityKnown = new Promise((resolve) => (this.markIdentityKnown = resolve));
    this.ready = this.init()
      .catch(() => undefined)
      .finally(() => this.markIdentityKnown());
  }

  /**
   * Device facts feature flags filter on (`@rocapine/rocalytics-sdk/flags`). Resolves as soon as
   * the roca id is known, without waiting for identify or install; null when the client is inert.
   * Never rejects.
   */
  async flagContext(): Promise<FlagDeviceContext | null> {
    await this.identityKnown;
    const native = this.native;
    if (!native || !this.rocaId) return null;
    try {
      const app = native.application;
      this.installTime ??= app
        .getInstallationTimeAsync()
        .then((d) => (d instanceof Date && Number.isFinite(d.getTime()) ? d.getTime() : null))
        .catch(() => null);
      return {
        appId: app.applicationId,
        platform: native.platform.OS,
        appVersion: app.nativeApplicationVersion,
        osVersion: native.device.osVersion ?? String(native.platform.Version),
        locale: intlOptions().locale ?? null,
        installTime: await this.installTime,
      };
    } catch {
      return null;
    }
  }

  /**
   * Where `sendOnboardingRun` delivers: the `/onboarding-response` endpoint of
   * `baseUrl`, marked ` (custom fetch)` when a `fetch` is passed, which may
   * never reach it, so that it never counts as the real endpoint.
   */
  get onboardingRunDestination(): string {
    const url = `${this.options.baseUrl ?? ROCALYTICS_API_BASE}/functions/v1/onboarding-response`;
    return this.options.fetch ? `${url} (custom fetch)` : url;
  }

  /** Where `sendPaywallPresentation` delivers, marked ` (custom fetch)` like `onboardingRunDestination`. */
  get paywallPresentationDestination(): string {
    const url = `${this.options.baseUrl ?? ROCALYTICS_API_BASE}/functions/v1/paywall-presentations`;
    return this.options.fetch ? `${url} (custom fetch)` : url;
  }

  /**
   * `{ Authorization: "Bearer <token>" }` when the client has a token that
   * fits `batch` (same app_id and platform, and every event's roca_id is null
   * or this client's roca id), else `{}`. A batch without `app_id` or
   * `platform` gets `{}`; without `batch`, only the client's roca id is
   * checked. Resolves within `attest.waitMs` (default 3000), start-up
   * included: `{}` when that runs out. Never throws.
   */
  attestHeaders(batch?: AttestBatch): Promise<Record<string, string>> {
    const timers = this.options.timers ?? systemTimers;
    return new Promise((resolve) => {
      let done = false;
      let handle: unknown;
      const finish = (headers: Record<string, string>) => {
        if (done) return;
        done = true;
        try {
          timers.clearTimeout(handle);
        } catch {
          // nothing to clear
        }
        resolve(headers);
      };
      try {
        handle = timers.setTimeout(() => finish({}), this.options.attest?.waitMs ?? DEFAULT_ATTEST_WAIT_MS);
      } catch {
        finish({});
      }
      this.batchHeaders(batch).then(finish, () => finish({}));
    });
  }

  /** `attestHeaders` without its time bound. */
  private async batchHeaders(batch?: AttestBatch): Promise<Record<string, string>> {
    try {
      await this.started();
      const binding = await this.binding();
      if (!binding || binding.roca_id !== this.rocaId) return {};
      if (batch) {
        if (batch.app_id !== binding.app_id || batch.platform !== binding.platform) return {};
        if (batch.events?.some((e) => e.roca_id != null && e.roca_id !== binding.roca_id)) return {};
      }
      return { Authorization: `Bearer ${binding.token}` };
    } catch {
      return {};
    }
  }

  /** Sends one paywall presentation snapshot. The send of `createRocalyticsPaywallSink`; it never throws. */
  async sendPaywallPresentation(snapshot: PaywallPresentationSnapshot): Promise<SinkResult> {
    await this.started();
    if (!this.rocaId) return { outcome: "transient", reason: "the Rocalytics client is inert" };
    const fetch = this.fetchFn();
    if (!fetch) return { outcome: "transient", reason: "no fetch available" };
    try {
      let request = buildPaywallPresentationRequest(this.context(), snapshot);
      if (this.attest) request = await this.authorize(request);
      const response = await fetch(request.url, request.init);
      const body = await response.json().catch(() => undefined);
      return paywallIngestOutcome(response.status, body);
    } catch (error) {
      return { outcome: "transient", reason: String(error) };
    }
  }

  /** Sends a named analytics event. */
  async track(name: TrackEventName, properties?: Record<string, unknown>): Promise<void> {
    await this.started();
    if (!this.rocaId) return;
    await this.sendTrack(name, properties || {});
  }

  /** The same as `track`. */
  async trackEvent(name: TrackEventName, properties?: Record<string, unknown>): Promise<void> {
    await this.track(name, properties);
  }

  /**
   * Sends a custom event with any name. It is not stored as an analytics
   * event: the API passes it on to drive automations, with
   * `properties` as template variables. Deduplicated on `${rocaId}-${name}`,
   * so a once-ever event can be re-fired safely; pass `dedupSuffix` (a date,
   * say) to keep each occurrence of a recurring event distinct.
   */
  async trackCustomEvent(name: string, properties?: Record<string, unknown>, dedupSuffix?: string): Promise<void> {
    await this.started();
    if (!this.rocaId) return;
    await this.sendTrack(name, properties || {}, `${this.rocaId}-${name}${dedupSuffix ? `-${dedupSuffix}` : ""}`, true);
  }

  /** Sends `purchase`, deduplicated per original transaction. */
  async trackPurchase(params: TrackPurchaseParams): Promise<void> {
    await this.started();
    if (!this.rocaId) return;
    const { isTrial, value, currency, originalTransactionIdentifier, product, transaction, redemptionResult, purchaseType } = params;
    const productIdentifier = (product as { productIdentifier?: unknown } | undefined)?.productIdentifier;
    const experimental: Record<string, unknown> = {};
    if (product !== undefined) experimental.product = product;
    if (transaction !== undefined) experimental.transaction = transaction;
    if (redemptionResult !== undefined) experimental.redemption_result = redemptionResult;
    const properties: Record<string, unknown> = {
      is_trial: isTrial,
      original_transaction_identifier: originalTransactionIdentifier,
      product_id: params.productId ?? (typeof productIdentifier === "string" ? productIdentifier : undefined),
      price: value,
      currency_code: currency,
      ...(purchaseType !== undefined && PURCHASE_TYPES.includes(purchaseType) ? { purchase_type: purchaseType } : {}),
      // Omitted when empty: the raw purchase objects, forwarded as given.
      ...(Object.keys(experimental).length > 0 ? { experimental } : {}),
    };
    if (purchaseType !== undefined && !PURCHASE_TYPES.includes(purchaseType)) {
      this.report({ code: "unknown-purchase-type", message: `purchaseType ${JSON.stringify(purchaseType)} is not one of ${PURCHASE_TYPES.join(", ")}, so it was not sent` });
    }
    await this.sendTrack("purchase", properties, `${this.rocaId}-purchase-${originalTransactionIdentifier}`);
  }

  /** Attaches identifiers to the device's identity. Null and undefined values are dropped. */
  async identify(identifiers: IdentifyParams): Promise<void> {
    await this.started();
    if (!this.rocaId) return;
    await this.sendIdentify(identifiers);
  }

  /**
   * Switches the device to a roca id created elsewhere (a web purchase being
   * redeemed), so web and app are one user. Waits for `ready`. The id must be
   * a UUID (any case, kept as given); an invalid one is ignored and reported
   * (`invalid-roca-id`), and the current id is a no-op. The id is stored under
   * both roca id keys before the client switches to it, so every later call
   * and every later launch uses it; when it cannot be stored the current id is
   * kept and `identity-adopt-failed` reported. Then the device is identified
   * under it as at start-up, unless `identifyOnStart` is `false` (the app then
   * calls `identify()` itself). Rejects only if that identify fails, with the
   * id already adopted. Events already sent stay under the previous id; await
   * it before calls that must carry the new one.
   */
  async adoptRocaId(id: string): Promise<void> {
    await this.started();
    const native = this.native;
    if (!this.rocaId || !native) return;
    if (typeof id !== "string" || !ROCA_ID_PATTERN.test(id)) {
      this.report({ code: "invalid-roca-id", message: "adoptRocaId was given a value that is not a UUID, so the roca id was not changed" });
      return;
    }
    if (id === this.rocaId) return;
    const store = native.secureStore;
    try {
      await store.setItemAsync(ROCA_ID_KEY, id);
    } catch (error) {
      this.report({ code: "identity-adopt-failed", message: `the roca id could not be stored under ${ROCA_ID_KEY}, so the current one was kept: ${message(error)}` });
      return;
    }
    // Under the legacy key too, for the reason readOrMintRocaId gives.
    try {
      await store.setItemAsync(LEGACY_ROCA_ID_KEY, id);
    } catch (error) {
      this.report({ code: "identity-legacy-write-failed", message: `the roca id was not also written to ${LEGACY_ROCA_ID_KEY}: ${message(error)}` });
    }
    this.rocaId = id;
    if (this.options.identifyOnStart !== false) await this.sendIdentify(await this.deviceIdentifiers(native));
  }

  /**
   * Call on every onboarding navigation change: entering a step, answering on
   * it, or moving on. Sends every step seen so far; the API keeps the latest
   * snapshot per roca id, so calls need no batching or debouncing.
   *
   * The same `stepId` as the current step merges `answers` into it. A
   * different one closes the current step and opens a new one, so returning
   * to an earlier step appends it again. `metadata` is merged into what was
   * sent before.
   */
  async trackOnboarding(stepId: string, answers?: OnboardingStepAnswers, metadata?: OnboardingMetadata): Promise<void> {
    await this.started();
    if (!this.rocaId) return;
    if (metadata) this.onboardingMetadata = { ...this.onboardingMetadata, ...metadata };
    const now = new Date(this.clock.now()).toISOString();
    const current = this.onboardingResponses[this.onboardingResponses.length - 1];
    if (current && current.step_id === stepId) {
      if (answers) current.answers = { ...current.answers, ...answers };
    } else {
      if (current && current.exited_at === null) current.exited_at = now;
      this.onboardingResponses.push({ step_id: stepId, entered_at: now, exited_at: null, answers: answers ?? {} });
    }
    await this.send(
      buildOnboardingResponseRequest(this.context(), {
        onboarding_metadata: this.onboardingMetadata ?? undefined,
        sent_at: now,
        responses: this.onboardingResponses,
      }),
      "onboarding-response",
    );
  }

  /**
   * The server-computed demand score (1 to 100) for this install. Waits for
   * `ready` on purpose: the endpoint answers 404 until `/identify` has created
   * the identity, and computes the score from it.
   */
  async getDemandScore(signals?: DemandScoreSignals): Promise<DemandScoreResult> {
    await this.started();
    if (!this.rocaId) throw new Error("[ROCALYTICS] demand-score unavailable: client failed to initialize");
    const response = await this.send(buildDemandScoreRequest(this.context(), signals), "demand-score");
    return (await response.json()) as DemandScoreResult;
  }

  /**
   * Delivers one onboarding run snapshot where its Studio API version says
   * (`routesOf`, from the tracker's `meta.serving`): as a run body
   * (`toOnboardingRunBody`) to `/onboarding-response` for version 1 or none, as
   * typed events (`toOnboardingEventsBatch`) to `<ingestBaseUrl>/v2/onboarding`
   * for version 2, and both for 2_dual. Then, for an accepted completed snapshot, sends `onboarding_completed`
   * once per run. Its deduplication id is run-scoped,
   * `${rocaId}-onboarding_completed-${run_id}` (the API only requires the
   * `${rocaId}-${name}` prefix), so each completed run on a device counts
   * once, and a resend of the same run's completion is deduplicated. A failed
   * completion event makes the send transient, so a retry sends it. This is
   * the send of `createRocalyticsOnboardingSink`; it never throws.
   */
  async sendOnboardingRun(snapshot: OnboardingRunSnapshot, meta?: SendMeta): Promise<SinkResult> {
    await this.started();
    if (!this.rocaId) return { outcome: "transient", reason: "the Rocalytics client is inert" };
    const fetch = this.fetchFn();
    if (!fetch) return { outcome: "transient", reason: "no fetch available" };
    try {
      const routes = routesOf(meta);
      const results = await Promise.all([
        routes.v1 ? this.sendOnboardingRunV1(fetch, snapshot) : null,
        routes.v2 ? this.sendOnboardingEvents(fetch, snapshot, routes.v2) : null,
      ]);
      const result = combineRouteResults(results[0], results[1]);
      if (result.outcome === "accepted" && snapshot.status === "completed" && !this.completionSent.has(snapshot.run_id)) {
        await this.sendTrack("onboarding_completed", {}, `${this.rocaId}-onboarding_completed-${snapshot.run_id}`);
        this.completionSent.add(snapshot.run_id);
      }
      return result;
    } catch (error) {
      return { outcome: "transient", reason: String(error) };
    }
  }

  /** The run body to `/onboarding-response` (API version 1, and 2_dual). Throws on a network failure. */
  private async sendOnboardingRunV1(fetch: FetchLike, snapshot: OnboardingRunSnapshot): Promise<SinkResult> {
    let request = buildOnboardingResponseRequest(this.context(), toOnboardingRunBody(snapshot));
    if (this.attest) request = await this.authorize(request);
    const response = await fetch(request.url, request.init);
    const body = response.ok ? undefined : await response.json().catch(() => undefined);
    return rocalyticsOutcome(response.status, body);
  }

  /**
   * The run as typed events to `/v2/onboarding` (API version 2, and 2_dual). Every event the
   * snapshot implies, so a lost send is healed by the next. Throws on a network failure.
   */
  private async sendOnboardingEvents(fetch: FetchLike, snapshot: OnboardingRunSnapshot, v2: V2Route): Promise<SinkResult> {
    const context = this.context();
    if (!context.applicationId) return { outcome: "rejected", reason: "/v2/onboarding needs the app's bundle id or package name" };
    const batch = toOnboardingEventsBatch(snapshot, { appId: context.applicationId, rocaId: context.rocaId, apiVersion: v2.apiVersion }, v2.draw);
    const request = buildOnboardingEventsRequest(context, batch);
    const response = await fetch(request.url, request.init);
    const body = await response.json().catch(() => undefined);
    return rocalyticsOutcome(response.status, body);
  }

  // --- internals --------------------------------------------------------------

  private async init(): Promise<void> {
    const native = this.loadModules();
    if (!native) return;
    try {
      this.rocaId = await this.readOrMintRocaId(native);
    } catch (error) {
      this.report({ code: "identity-unavailable", message: `the stored roca id could not be read, so none is minted; it will be read again: ${message(error)}` });
      this.unread = native;
      this.scheduleRetry();
      return;
    }
    await this.startUp(native);
  }

  /** `ready`, plus one more read of the stored id when it could not be read so far. Never rejects. */
  private async started(): Promise<void> {
    await this.ready;
    await this.recover();
  }

  /** Reads the stored id again and finishes start-up. One at a time; does nothing once the id is known. Never rejects. */
  private recover(): Promise<void> {
    if (this.recovery) return this.recovery;
    const native = this.unread;
    if (!native) return Promise.resolve();
    this.clearRetry();
    this.recovery = (async () => {
      try {
        this.rocaId = await this.readOrMintRocaId(native);
      } catch {
        return; // reported by the first read
      }
      this.unread = null;
      await this.startUp(native);
    })()
      .catch(() => undefined)
      .finally(() => {
        this.recovery = null;
        if (this.unread) this.scheduleRetry();
      });
    return this.recovery;
  }

  private scheduleRetry(): void {
    this.clearRetry();
    const delay = IDENTITY_RETRY_MS[Math.min(this.retries++, IDENTITY_RETRY_MS.length - 1)];
    try {
      this.retryTimer = (this.options.timers ?? systemTimers).setTimeout(() => void this.recover(), delay);
    } catch {
      // no timer: the next method call reads it
    }
  }

  private clearRetry(): void {
    if (this.retryTimer === null) return;
    try {
      (this.options.timers ?? systemTimers).clearTimeout(this.retryTimer);
    } catch {
      // nothing to clear
    }
    this.retryTimer = null;
  }

  /** Start-up once the roca id is known: attestation, identify, the install event. Never rejects. */
  private async startUp(native: RocalyticsModules): Promise<void> {
    const store = native.secureStore;
    this.native = native;
    this.markIdentityKnown();
    this.attest = this.createAttest(native);
    try {
      if (this.options.identifyOnStart !== false) await this.sendIdentify(await this.deviceIdentifiers(native));

      this.deviceContext = await this.readDeviceContext(native);

      let tracked = await store.getItemAsync(INSTALL_TRACKED_KEY);
      for (const key of LEGACY_INSTALL_TRACKED_KEYS) tracked = tracked || (await store.getItemAsync(key));
      if (!tracked) {
        const installTime = await native.application.getInstallationTimeAsync();
        // Waits for the first attestation (patient), so the install carries the token.
        await this.sendTrack("install", { install_time: installTime }, undefined, undefined, INSTALL_WAIT);
        await store.setItemAsync(INSTALL_TRACKED_KEY, "true");
        if (this.options.installPing !== false) await this.sendInstallPing();
      }
    } catch (error) {
      this.report({ code: "init-failed", message: message(error) });
    }
  }

  /** The attest token manager, when attestation is on and possible: ExpoAppIntegrity in the binary, iOS or Android, an app id. */
  private createAttest(native: RocalyticsModules): AttestTokenManager | null {
    const options = this.options.attest;
    const appId = native.application.applicationId;
    if (options?.disabled === true || !native.attest || !appId) return null;
    try {
      const storage = secureStoreStorage(native.secureStore);
      const provider = toAttestProvider(native.attest, native.platform.OS, { storage, crypto: native.crypto });
      if (!provider) return null;
      return createAttestTokenManager({
        provider,
        appId,
        getRocaId: () => this.rocaId,
        attestUrl: `${this.options.baseUrl ?? ROCALYTICS_API_BASE}/functions/v1/attest`,
        fetch: (url, init) => {
          const fetch = this.fetchFn();
          // FetchLike is typed POST-only; the manager also GETs the challenge.
          return fetch ? fetch(url, init as RocalyticsRequest["init"]) : Promise.reject(new Error("no fetch available"));
        },
        storage,
        clock: this.clock,
        timers: this.options.timers ?? systemTimers,
        appVersion: native.application.nativeApplicationVersion,
        cloudProjectNumber: options?.cloudProjectNumber,
        onDiagnostic: this.report,
      });
    } catch (error) {
      this.report({ code: "attest-unavailable", message: `requests go out without an attest token: ${message(error)}` });
      return null;
    }
  }

  /** The manager's token and what it is bound to, or null. Never throws. */
  private async binding(wait?: AttestWait): Promise<AttestBinding | null> {
    if (!this.attest) return null;
    try {
      return wait ? await this.attest.getBinding(wait.ms, { patient: true }) : await this.attest.getBinding(this.options.attest?.waitMs);
    } catch {
      return null;
    }
  }

  /**
   * `request` with the token, when the token is bound to the request's own
   * X-Application-ID, X-Platform and X-Roca-ID (the roca id may have changed
   * while the request waited); else `request` as is.
   */
  private async authorize(request: RocalyticsRequest, wait?: AttestWait): Promise<RocalyticsRequest> {
    const binding = await this.binding(wait);
    const h = request.init.headers;
    const fits = binding !== null && binding.app_id === h["X-Application-ID"] && binding.platform === h["X-Platform"] && binding.roca_id === h["X-Roca-ID"];
    return withAuthorization(request, fits ? binding.token : null);
  }

  private loadModules(): RocalyticsModules | null {
    const injected = this.options.modules;
    if (injected) return injected;
    let reason = "no native modules were provided";
    if (injected === undefined) {
      const result = loadExpoModules();
      if (result.ok) return result.modules;
      reason = result.reason;
    }
    this.report({ code: "native-modules-unavailable", message: `Rocalytics is disabled for this session: ${reason}` });
    return null;
  }

  /**
   * The corrected key's id; else the legacy key's id, copied to the corrected
   * key; else a new id, written under both keys. A read that fails throws, so
   * no id is ever minted while a key may still hold one.
   */
  private async readOrMintRocaId(native: RocalyticsModules): Promise<string> {
    const store = native.secureStore;
    const current = await store.getItemAsync(ROCA_ID_KEY);
    if (current) return current;
    const legacy = await store.getItemAsync(LEGACY_ROCA_ID_KEY);
    if (legacy) {
      try {
        await store.setItemAsync(ROCA_ID_KEY, legacy);
      } catch (error) {
        this.report({ code: "identity-migration-failed", message: `the roca id was kept but not copied to ${ROCA_ID_KEY}: ${message(error)}` });
      }
      return legacy;
    }
    const id = native.crypto.randomUUID();
    await store.setItemAsync(ROCA_ID_KEY, id);
    // Also under the legacy key: if a later over-the-air rollback brings back
    // a bundle with a copied client, which reads only that key, it finds this
    // id instead of minting a second identity for the same device.
    try {
      await store.setItemAsync(LEGACY_ROCA_ID_KEY, id);
    } catch (error) {
      this.report({ code: "identity-legacy-write-failed", message: `the roca id was not also written to ${LEGACY_ROCA_ID_KEY}: ${message(error)}` });
    }
    return id;
  }

  /** What start-up identifies the device with. */
  private async deviceIdentifiers(native: RocalyticsModules): Promise<IdentifyParams> {
    const idfv = native.platform.OS === "ios" ? await native.application.getIosIdForVendorAsync() : null;
    const androidId = native.platform.OS === "android" ? native.application.getAndroidId() : null;
    return { idfv, android_id: androidId, locale: intlOptions().locale };
  }

  private async readDeviceContext(native: RocalyticsModules): Promise<DeviceContext> {
    const { application: app, device, platform } = native;
    const { width, height, scale } = native.dimensions.get("screen");
    let ip: string | null = null;
    try {
      const result = await native.network.getIpAddressAsync();
      if (result && result !== "0.0.0.0") ip = result;
    } catch {
      // The ip is best-effort.
    }
    const { locale, timeZone } = intlOptions();
    const brand = device.brand ?? platform.OS;
    const model = device.modelName ?? "Unknown";
    const osName = device.osName ?? platform.OS;
    const osVersion = device.osVersion ?? String(platform.Version);
    return {
      ip,
      user_agent: `${app.applicationName ?? "App"}/${app.nativeApplicationVersion ?? "1.0"} (${brand} ${model}; ${osName} ${osVersion}; ${locale})`,
      device_model: device.modelName,
      device_brand: device.brand,
      device_manufacturer: device.manufacturer,
      os_name: device.osName,
      os_version: device.osVersion,
      screen_width: width,
      screen_height: height,
      screen_scale: scale,
      timezone: timeZone,
      locale,
      app_version: app.nativeApplicationVersion,
      app_build: app.nativeBuildVersion,
    };
  }

  /** Only called once `rocaId` and the modules are set. */
  private context(): RequestContext {
    return {
      rocaId: this.rocaId as string,
      applicationId: this.native?.application.applicationId ?? null,
      platform: this.native?.platform.OS ?? "unknown",
      baseUrl: this.options.baseUrl,
      ingestBaseUrl: this.options.ingestBaseUrl,
    };
  }

  private fetchFn(): FetchLike | undefined {
    return this.options.fetch ?? (globalThis as { fetch?: FetchLike }).fetch;
  }

  /**
   * Sends `request`, with the attest token except to the attribution worker. Without a manager it sends at once, as before attestation.
   * Sent without a token and answered 401 attestation_required (an app in enforce), it waits for the attestation
   * (patient, up to INSTALL_ATTEST_WAIT_MS) and, with a token, sends it once more.
   */
  private async send(request: RocalyticsRequest, endpoint: string, detail?: string, wait?: AttestWait) {
    const fetch = this.fetchFn();
    if (!fetch) throw new Error(`[ROCALYTICS] ${endpoint} failed: no fetch available`);
    if (!this.attest || endpoint === "install-ping") return sendRocalyticsRequest(fetch, request, endpoint, detail);
    const authorized = await this.authorize(request, wait);
    try {
      return await sendRocalyticsRequest(fetch, authorized, endpoint, detail);
    } catch (error) {
      const required = error instanceof RocalyticsHttpError && error.status === 401 && error.error === "attestation_required";
      if (!required || authorized !== request) throw error;
      const retry = await this.authorize(request, INSTALL_WAIT);
      if (retry === request) throw error;
      return sendRocalyticsRequest(fetch, retry, endpoint, detail);
    }
  }

  private async sendIdentify(identifiers: IdentifyParams): Promise<void> {
    const payload = Object.fromEntries(Object.entries(identifiers).filter(([, v]) => v != null));
    await this.send(buildIdentifyRequest(this.context(), payload), "identify");
  }

  // Best-effort: the install is already recorded, so a failure is reported, not thrown.
  private async sendInstallPing(): Promise<void> {
    try {
      await this.send(buildInstallPingRequest(this.context(), this.options.attributionBaseUrl), "install-ping");
    } catch (error) {
      this.report({ code: "install-ping-failed", message: message(error) });
    }
  }

  private async sendTrack(name: string, properties: Record<string, unknown>, deduplicationId?: string, customEvent?: boolean, wait?: AttestWait): Promise<void> {
    const request = buildTrackRequest(this.context(), {
      name,
      properties,
      deviceContext: this.deviceContext,
      deduplicationId,
      customEvent,
    });
    await this.send(request, "track", name, wait);
  }
}

/** A patient wait for the attest token: it waits on an attestation another request gave up on. */
interface AttestWait {
  ms: number;
}
const INSTALL_WAIT: AttestWait = { ms: INSTALL_ATTEST_WAIT_MS };
