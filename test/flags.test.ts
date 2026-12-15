import { describe, expect, it } from "vitest";
import { memoryStorage } from "../src/core";
import { createUseFlag, RocalyticsFlags, type FlagDeviceContext, type FlagsFetch, type RulesFile } from "../src/flags";
import { ManualTime, flushMicrotasks } from "./fakes";

const APP = "com.example.app";
const CONTEXT: FlagDeviceContext = { appId: APP, platform: "ios", appVersion: "1.17.0", osVersion: "17.2", locale: "fr-FR", installTime: Date.parse("2026-01-08T08:00:00.000Z") };

function rules(revision: number, state: "on" | "off" = "on", bp = 10000, extra: Partial<RulesFile["flags"]> = {}): RulesFile {
  return {
    schema: 1, app_id: APP, revision, published_at: "2026-01-10T08:00:00Z",
    flags: {
      signup_cta: {
        state, flag_revision: revision, salt: "signup_cta.k7f3a9", control: "control",
        variants: { b: { label: "Start free" }, control: { label: "Create account" } },
        audiences: [{ id: "everyone", filters: [], split: [["b", bp], ["control", 10000 - bp]] }],
      },
      ...extra,
    },
  };
}

type Reply = { status: number; body?: unknown; etag?: string; raw?: string } | Error;

function server(first: Reply) {
  let next: Reply | (() => Promise<Reply>) = first;
  const calls: { url: string; headers: Record<string, string> }[] = [];
  const fetch: FlagsFetch = async (url, init) => {
    calls.push({ url, headers: init.headers });
    const r = typeof next === "function" ? await next() : next;
    if (r instanceof Error) throw r;
    const text = r.raw ?? (r.body === undefined ? "" : JSON.stringify(r.body));
    return { status: r.status, headers: { get: (n: string) => (n === "etag" ? r.etag ?? null : null) }, text: async () => text };
  };
  return { fetch, calls, set: (r: Reply | (() => Promise<Reply>)) => (next = r) };
}

const ok = (file: RulesFile): Reply => ({ status: 200, body: file, etag: `"${file.revision}"` });

function setup(o: { reply?: Reply; storage?: ReturnType<typeof memoryStorage>; host?: Partial<{ rocaId: string | null; context: FlagDeviceContext | null }>; overrides?: Record<string, unknown>; userId?: string | null } = {}) {
  const time = new ManualTime();
  const srv = server(o.reply ?? ok(rules(1)));
  const tracked: { name: string; properties?: Record<string, unknown> }[] = [];
  const diagnostics: string[] = [];
  let appStateListener: ((s: string) => void) | null = null;
  const storage = o.storage ?? memoryStorage();
  const flags = new RocalyticsFlags(
    { rocaId: o.host && "rocaId" in o.host ? o.host.rocaId! : "6f1c2a4e-8b3d-4c5e-9f70-1a2b3c4d5e6f", flagContext: async () => (o.host && "context" in o.host ? o.host.context! : CONTEXT) },
    {
      analytics: { track: (name, properties) => void tracked.push({ name, properties }), getUserId: () => o.userId ?? null },
      storage, fetch: srv.fetch, clock: time.clock, timers: time.timers, overrides: o.overrides,
      appState: { addEventListener: (_t, l) => ((appStateListener = l), { remove: () => (appStateListener = null) }) },
      onDiagnostic: (d) => void diagnostics.push(d.code),
    },
  );
  return { flags, time, srv, tracked, diagnostics, storage, foreground: () => appStateListener?.("active") };
}

const DEFAULT = { label: "Default" };

describe("RocalyticsFlags", () => {
  it("reads the fetched file once ready, and sends one $exposure per flag and variant", async () => {
    const { flags, tracked, srv } = setup();
    expect(flags.get("signup_cta", DEFAULT)).toBe(DEFAULT); // before ready
    await flags.ready;
    expect(srv.calls[0].url).toBe(`https://flags.rocapine.io/v1/flags/${APP}`);
    expect(flags.get("signup_cta", DEFAULT)).toEqual({ label: "Start free" });
    flags.get("signup_cta", DEFAULT);
    expect(tracked).toEqual([{ name: "$exposure", properties: { flag: "signup_cta", variant: "b", reason: "matched", audience: "everyone", flag_revision: 1, rules_revision: 1 } }]);
  });

  it("hands back the code default for a flag not in the file, with a $default exposure", async () => {
    const { flags, tracked } = setup();
    await flags.ready;
    expect(flags.get("missing", 3)).toBe(3);
    expect(tracked[0].properties).toMatchObject({ flag: "missing", variant: "$default", reason: "unknown_flag", audience: null, flag_revision: null, rules_revision: 1 });
  });

  it("reads code defaults (no_rules) when the app has no file (404)", async () => {
    const { flags, tracked } = setup({ reply: { status: 404, body: { error: "no_rules" } } });
    await flags.ready;
    expect(flags.get("signup_cta", DEFAULT)).toBe(DEFAULT);
    expect(tracked[0].properties).toMatchObject({ variant: "$default", reason: "no_rules", rules_revision: null });
  });

  it("starts offline from the stored file", async () => {
    const storage = memoryStorage();
    const first = setup({ storage });
    await first.flags.ready;
    await flushMicrotasks();
    const second = setup({ storage, reply: new Error("offline") });
    await second.flags.ready;
    expect(second.flags.get("signup_cta", DEFAULT)).toEqual({ label: "Start free" });
    expect(second.diagnostics).toContain("flags-fetch-failed");
  });

  it("sends the stored ETag and keeps the file on 304", async () => {
    const storage = memoryStorage();
    await setup({ storage }).flags.ready;
    await flushMicrotasks();
    const again = setup({ storage, reply: { status: 304 } });
    await again.flags.ready;
    expect(again.srv.calls[0].headers["if-none-match"]).toBe('"1"');
    expect(again.flags.get("signup_cta", DEFAULT)).toEqual({ label: "Start free" });
  });

  it("ignores a file with a lower revision than the stored one", async () => {
    const storage = memoryStorage();
    await setup({ storage, reply: ok(rules(5)) }).flags.ready;
    await flushMicrotasks();
    const again = setup({ storage, reply: ok(rules(4, "off")) });
    await again.flags.ready;
    expect(again.flags.get("signup_cta", DEFAULT)).toEqual({ label: "Start free" });
    expect(again.diagnostics).toContain("flags-rules-older");
    expect(again.flags.rulesRevision).toBe(5);
  });

  it("refuses a file over 256 KB and keeps the last good one", async () => {
    const storage = memoryStorage();
    await setup({ storage }).flags.ready;
    await flushMicrotasks();
    const big = rules(2, "on", 10000, { pad: { ...rules(2).flags.signup_cta, variants: { control: "x".repeat(300 * 1024) } } });
    const again = setup({ storage, reply: ok(big) });
    await again.flags.ready;
    expect(again.diagnostics).toContain("flags-rules-too-large");
    expect(again.flags.rulesRevision).toBe(1);
  });

  it("resolves ready after readyTimeoutMs with what it has, and stores the late file for the next launch", async () => {
    const storage = memoryStorage();
    let release!: (r: Reply) => void;
    const { flags, srv, time } = setup({ storage, reply: { status: 404 } });
    srv.set(() => new Promise<Reply>((r) => (release = r)));
    // the first fetch already left with the 404 reply; build a fresh instance on the slow server
    const slow = new RocalyticsFlags({ rocaId: "u1", flagContext: async () => CONTEXT }, { storage, fetch: srv.fetch, clock: time.clock, timers: time.timers, onDiagnostic: () => {} });
    let done = false;
    void slow.ready.then(() => (done = true));
    await time.advance(1999);
    expect(done).toBe(false);
    await time.advance(1);
    expect(done).toBe(true);
    expect(slow.get("signup_cta", DEFAULT)).toBe(DEFAULT);
    release(ok(rules(3)));
    await flushMicrotasks();
    expect(slow.get("signup_cta", DEFAULT)).toBe(DEFAULT); // the session keeps its snapshot
    expect(JSON.parse(storage.dump()[`rocalytics.flags.v1.${APP}`]).file.revision).toBe(3);
    void flags;
  });

  it("turns a flag Off mid-session at once and fires onChange; other changes wait for the next launch", async () => {
    const { flags, srv, time, foreground, tracked } = setup({ reply: ok(rules(1, "on", 10000, { other: { ...rules(1).flags.signup_cta, variants: { control: 1, b: 2 }, audiences: [{ id: "everyone", filters: [], split: [["b", 0], ["control", 10000]] }] } })) });
    await flags.ready;
    expect(flags.get("signup_cta", DEFAULT)).toEqual({ label: "Start free" });
    expect(flags.get("other", 0)).toBe(1);
    let changes = 0;
    flags.onChange(() => changes++);
    srv.set(ok(rules(2, "off", 10000, { other: { ...rules(1).flags.signup_cta, variants: { control: 1, b: 2 }, audiences: [{ id: "everyone", filters: [], split: [["b", 10000], ["control", 0]] }] } })));
    foreground();
    await flushMicrotasks();
    expect(srv.calls.length).toBe(1); // within 5 minutes: throttled
    await time.advance(5 * 60_000);
    foreground();
    await flushMicrotasks();
    expect(srv.calls.length).toBe(2);
    expect(changes).toBe(1);
    expect(flags.version).toBe(1);
    expect(flags.get("signup_cta", DEFAULT)).toEqual({ label: "Create account" });
    expect(flags.get("other", 0)).toBe(1); // a raised share applies next launch
    expect(tracked.map((t) => [t.properties!.flag, t.properties!.variant, t.properties!.reason])).toEqual([
      ["signup_cta", "b", "matched"],
      ["other", "control", "matched"],
      ["signup_cta", "control", "flag_off"],
    ]);
  });

  it("falls back to the default when the JSON type differs, reports it once and sends no exposure", async () => {
    const { flags, diagnostics, tracked } = setup();
    await flags.ready;
    expect(flags.get("signup_cta", "text")).toBe("text");
    expect(flags.get("signup_cta", "text")).toBe("text");
    expect(diagnostics.filter((d) => d === "flag_type_mismatch")).toHaveLength(1);
    expect(tracked).toEqual([]);
    expect(flags.get("signup_cta", [] as unknown[])).toEqual([]); // array is not object
  });

  it("dev overrides: a variant key or a raw value, never an exposure", async () => {
    const { flags, tracked } = setup({ overrides: { signup_cta: "control", raw: { label: "Mine" } } });
    await flags.ready;
    expect(flags.get("signup_cta", DEFAULT)).toEqual({ label: "Create account" });
    expect(flags.get("raw", DEFAULT)).toEqual({ label: "Mine" });
    expect(tracked).toEqual([]);
  });

  it("filters on device facts, signed_in and custom attributes", async () => {
    const targeted = rules(1, "on", 0, {
      t: {
        state: "on", flag_revision: 1, salt: "t", control: "control", variants: { yes: true, control: false },
        audiences: [
          { id: "fr_new_free", filters: [{ attr: "country", op: "in", values: ["FR"] }, { attr: "language", op: "in", values: ["fr"] }, { attr: "days_since_install", op: "lt", value: 7 }, { attr: "platform", op: "is", value: "ios" }, { attr: "app_version", op: "gte", value: "1.10" }, { attr: "signed_in", op: "is", value: true }, { attr: "custom.plan", op: "is", value: "free" }], split: [["yes", 10000], ["control", 0]] },
          { id: "everyone", filters: [], split: [["yes", 0], ["control", 10000]] },
        ],
      },
    });
    const { flags } = setup({ reply: ok(targeted), userId: "user-1" });
    await flags.ready;
    expect(flags.get("t", false)).toBe(false); // custom.plan unknown
    flags.setAttributes({ plan: "free" });
    expect(flags.get("t", false)).toBe(true);
    flags.setAttributes({ plan: null });
    expect(flags.get("t", false)).toBe(false);
  });

  it("is inert without a roca id: code defaults, no fetch, no exposure", async () => {
    const { flags, srv, tracked, diagnostics } = setup({ host: { rocaId: null } });
    await flags.ready;
    expect(flags.get("signup_cta", DEFAULT)).toBe(DEFAULT);
    expect(srv.calls).toEqual([]);
    expect(tracked).toEqual([]);
    expect(diagnostics).toContain("flags-inert");
  });

  it("dispose stops foreground refreshes", async () => {
    const { flags, srv, time, foreground } = setup();
    await flags.ready;
    flags.dispose();
    await time.advance(10 * 60_000);
    foreground();
    await flushMicrotasks();
    expect(srv.calls.length).toBe(1);
  });
});

describe("createUseFlag", () => {
  it("subscribes to onChange and reads the flag", async () => {
    const { flags, srv, time } = setup();
    await flags.ready;
    let subscribed: (() => void) | null = null;
    const react = {
      useSyncExternalStore<S>(subscribe: (cb: () => void) => () => void, get: () => S): S {
        subscribe(() => (subscribed = null));
        subscribed = () => {};
        return get();
      },
    };
    const useFlag = createUseFlag(react, flags);
    expect(useFlag("signup_cta", DEFAULT)).toEqual({ label: "Start free" });
    expect(subscribed).not.toBeNull();
    srv.set(ok(rules(2, "off")));
    await time.advance(5 * 60_000);
    await flags.refresh();
    expect(subscribed).toBeNull(); // the store told React to re-render
    expect(useFlag("signup_cta", DEFAULT)).toEqual({ label: "Create account" });
  });
});
