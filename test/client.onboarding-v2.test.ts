// Studio API version 2: a run the Studio served under version 2 goes to
// /v2/onboarding as typed events, one served under 2_dual goes there and to
// /onboarding-response, and every other run goes to /onboarding-response as
// before. The version is fixed when the run starts and travels with each
// unsent snapshot, through an app kill too.
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { KITCHEN_SINK } from "../docs/onboarding-run.examples";
import type { OnboardingRunSnapshot, Sink, SinkResult, StartOptions } from "../src/onboarding";
import { RocalyticsClient, createRocalyticsOnboardingSink, type FetchLike } from "../src/client";
import { combineRouteResults, routesOf } from "../src/client/onboardingSink";
import { parsePersisted } from "../src/onboarding/persisted";
import { DOCS } from "./contract";
import { FakeSecureStore, IOS, ROCA_ID, fakeModules, stubIntl } from "./client.fakes";
import { MANIFEST, freshProcess, harness } from "./harness";
import { validate } from "./miniJsonSchema";

const schema = JSON.parse(fs.readFileSync(path.join(DOCS, "onboarding-events.schema.json"), "utf8"));
const SNAPSHOT: OnboardingRunSnapshot = KITCHEN_SINK[1].payload;
const COMPLETED: OnboardingRunSnapshot = KITCHEN_SINK.map((k) => k.payload).find((p) => p.status === "completed")!;
const SPLIT = { splitId: "split-1", splitRevision: 2, assignment: "split" } as const;

let restoreIntl: () => void;
beforeEach(() => {
  restoreIntl = stubIntl(IOS);
});
afterEach(() => restoreIntl());

type Reply = { status: number; json?: unknown };
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- request bodies parsed from JSON
type Json = any;
type Call = { url: string; path: string; headers: Record<string, string>; body: Json };

function fakeServers(replies: { v1?: () => Reply; v2?: () => Reply } = {}) {
  const calls: Call[] = [];
  const reply = ({ status, json }: Reply) => ({
    ok: status >= 200 && status < 300,
    status,
    json: async () => {
      if (json === undefined) throw new SyntaxError("Unexpected end of JSON input");
      return json;
    },
  });
  const fetch: FetchLike = async (url, init) => {
    const u = new URL(url);
    const body = init.body === undefined ? undefined : JSON.parse(init.body);
    calls.push({ url, path: u.pathname, headers: init.headers, body });
    if (u.pathname === "/functions/v1/onboarding-response") return reply(replies.v1?.() ?? { status: 204 });
    if (u.pathname === "/v2/onboarding") return reply(replies.v2?.() ?? { status: 200, json: { outcome: "accepted", accepted: 1, rejected: 0 } });
    return reply({ status: 200, json: {} });
  };
  const sent = (p: string) => calls.filter((c) => c.path === p);
  return { fetch, calls, sent };
}

const RETURNING = () => new FakeSecureStore({ "rocalytics-roca-id": ROCA_ID, "rocadata-install-tracked": "true" });
const clientFor = (fetch: FetchLike) => new RocalyticsClient({ modules: fakeModules(IOS, RETURNING()), fetch, onDiagnostic: () => {} });
const served = (apiVersion: string, extra: object = {}) => ({ serving: { apiVersion, ...extra } });

describe("routesOf: where a run goes, from how the Studio served it", () => {
  it("no meta, no version or version 1: /onboarding-response only", () => {
    expect(routesOf(undefined)).toEqual({ v1: true, v2: null });
    expect(routesOf({})).toEqual({ v1: true, v2: null });
    expect(routesOf(served("1"))).toEqual({ v1: true, v2: null });
    expect(routesOf({ serving: SPLIT })).toEqual({ v1: true, v2: null });
  });

  it("2: /v2/onboarding only; 2_dual: both; the split goes with the events", () => {
    expect(routesOf(served("2", SPLIT))).toEqual({ v1: false, v2: { apiVersion: "2", draw: SPLIT } });
    expect(routesOf(served("2_dual"))).toEqual({ v1: true, v2: { apiVersion: "2_dual", draw: { splitId: null, splitRevision: null, assignment: null } } });
  });

  it("the campaign goes with the events, alone or with the split; a revision never goes without it", () => {
    const campaign = { campaignId: "c-1", campaignRevision: 3 };
    expect(routesOf(served("2", { ...SPLIT, ...campaign })).v2?.draw).toEqual({ ...SPLIT, ...campaign });
    expect(routesOf(served("2", { campaignRevision: 3 })).v2?.draw).not.toHaveProperty("campaignRevision");
  });

  it("a malformed meta reads as version 1", () => {
    expect(routesOf({ serving: "2" })).toEqual({ v1: true, v2: null });
    expect(routesOf(served("3"))).toEqual({ v1: true, v2: null });
    expect(routesOf({ serving: null })).toEqual({ v1: true, v2: null });
  });
});

describe("combineRouteResults", () => {
  const accepted: SinkResult = { outcome: "accepted" };
  it("one endpoint: its own result", () => {
    expect(combineRouteResults({ outcome: "ignored" }, null)).toEqual({ outcome: "ignored" });
    expect(combineRouteResults(null, { outcome: "rejected", reason: "x" })).toEqual({ outcome: "rejected", reason: "x" });
  });
  it("two: transient if either is, else rejected if either is, else accepted", () => {
    expect(combineRouteResults(accepted, { outcome: "transient", reason: "status 503" })).toEqual({ outcome: "transient", reason: "/v2/onboarding: status 503" });
    expect(combineRouteResults({ outcome: "rejected" }, { outcome: "transient" })).toMatchObject({ outcome: "transient" });
    expect(combineRouteResults(accepted, { outcome: "rejected", reason: "bad" })).toEqual({ outcome: "rejected", reason: "/v2/onboarding: bad" });
    expect(combineRouteResults({ outcome: "ignored" }, accepted)).toEqual({ outcome: "accepted" });
  });
});

describe("RocalyticsClient.sendOnboardingRun with how the run was served", () => {
  it("without meta, sends the run body to /onboarding-response only, as before", async () => {
    const s = fakeServers();
    expect(await clientFor(s.fetch).sendOnboardingRun(SNAPSHOT)).toEqual({ outcome: "accepted" });
    expect(s.sent("/functions/v1/onboarding-response")).toHaveLength(1);
    expect(s.sent("/v2/onboarding")).toHaveLength(0);
  });

  it("version 2: the run as typed events to in.rocapine.io/v2/onboarding, in the schema's shape, and nothing to /onboarding-response", async () => {
    const s = fakeServers();
    expect(await clientFor(s.fetch).sendOnboardingRun(SNAPSHOT, served("2", SPLIT))).toEqual({ outcome: "accepted" });
    expect(s.sent("/functions/v1/onboarding-response")).toHaveLength(0);
    const [call] = s.sent("/v2/onboarding");
    expect(call.url).toBe("https://in.rocapine.io/v2/onboarding");
    expect(call.headers).toEqual({ "Content-Type": "application/json" });
    expect(validate(schema, call.body)).toEqual([]);
    expect(call.body).toMatchObject({ app_id: IOS.applicationId, roca_id: ROCA_ID, api_version: "2" });
    const started = call.body.events.find((e: Json) => e.type === "onboarding_run_started");
    expect(started).toMatchObject({ split_id: "split-1", split_revision: 2, assignment: "split" });
    expect(started).not.toHaveProperty("campaign_id");
  });

  it("version 2: a run served from a campaign says so, in the schema's shape", async () => {
    const s = fakeServers();
    await clientFor(s.fetch).sendOnboardingRun(SNAPSHOT, served("2", { campaignId: "c-1", campaignRevision: 3 }));
    const [call] = s.sent("/v2/onboarding");
    expect(validate(schema, call.body)).toEqual([]);
    expect(call.body.events.find((e: Json) => e.type === "onboarding_run_started")).toMatchObject({ split_id: null, campaign_id: "c-1", campaign_revision: 3 });
  });

  it("version 2_dual: both endpoints; transient while either is", async () => {
    let v2: Reply = { status: 503, json: { reason: "try again" } };
    const s = fakeServers({ v2: () => v2 });
    const client = clientFor(s.fetch);
    expect(await client.sendOnboardingRun(SNAPSHOT, served("2_dual"))).toMatchObject({ outcome: "transient" });
    v2 = { status: 200, json: { outcome: "accepted" } };
    expect(await client.sendOnboardingRun(SNAPSHOT, served("2_dual"))).toEqual({ outcome: "accepted" });
    expect(s.sent("/functions/v1/onboarding-response")).toHaveLength(2);
    expect(s.sent("/v2/onboarding").map((c) => c.body.api_version)).toEqual(["2_dual", "2_dual"]);
  });

  it("version 2: a batch the ingest rejects is rejected, anything else is transient", async () => {
    let v2: Reply = { status: 400, json: { outcome: "rejected", reason: "schema_version must be 1" } };
    const s = fakeServers({ v2: () => v2 });
    const client = clientFor(s.fetch);
    expect(await client.sendOnboardingRun(SNAPSHOT, served("2"))).toEqual({ outcome: "rejected", reason: "schema_version must be 1" });
    v2 = { status: 503 };
    expect(await client.sendOnboardingRun(SNAPSHOT, served("2"))).toEqual({ outcome: "transient", reason: "status 503" });
  });

  it("version 2: an accepted completed run still sends onboarding_completed once", async () => {
    const s = fakeServers();
    const client = clientFor(s.fetch);
    await client.sendOnboardingRun(COMPLETED, served("2"));
    await client.sendOnboardingRun(COMPLETED, served("2"));
    expect(s.sent("/functions/v1/track").filter((c) => c.body.name === "onboarding_completed")).toHaveLength(1);
  });

  it("the stock sink passes the tracker's meta on", async () => {
    const s = fakeServers();
    const sink = createRocalyticsOnboardingSink(clientFor(s.fetch));
    await sink.send(SNAPSHOT, served("2"));
    expect(s.sent("/v2/onboarding")).toHaveLength(1);
  });
});

/** A sink that records what the tracker hands it, meta included. */
function recordingSink(answer: () => SinkResult = () => ({ outcome: "accepted" })) {
  const got: { seq: number; meta: unknown }[] = [];
  const sink: Sink<OnboardingRunSnapshot> = {
    destination: "memory://test-collector",
    send: (body, meta) => {
      got.push({ seq: body.seq, meta });
      return answer();
    },
  };
  return { sink, got };
}

const start = (studio: object) => ({ studio: { onboardingId: "87", ...studio }, manifest: MANIFEST }) as unknown as StartOptions;

describe("the tracker hands each send how its run was served", () => {
  it("a run started with apiVersion 2 sends every snapshot with { serving }", async () => {
    const r = recordingSink();
    const h = harness({ sinkObject: r.sink });
    const run = h.tracker.start(start({ apiVersion: "2", ...SPLIT }));
    run.enterStep("welcome");
    await h.tick();
    run.complete();
    await h.tick();
    expect(r.got.length).toBeGreaterThan(1);
    for (const g of r.got) expect(g.meta).toEqual({ serving: { apiVersion: "2", ...SPLIT } });
    h.tracker.dispose();
  });

  it("a run the Studio said nothing about is sent without meta, as before", async () => {
    const r = recordingSink();
    const h = harness({ sinkObject: r.sink });
    h.tracker.start(start({})).enterStep("welcome");
    await h.tick();
    expect(r.got.length).toBeGreaterThan(0);
    for (const g of r.got) expect(g.meta).toBeUndefined();
    h.tracker.dispose();
  });

  it("an unsent snapshot keeps its meta across an app kill", async () => {
    const failing = recordingSink(() => ({ outcome: "transient" }));
    const first = harness({ sinkObject: failing.sink });
    first.tracker.start(start({ apiVersion: "2_dual" })).enterStep("welcome");
    await first.tick();
    first.kill();

    const later = recordingSink();
    const second = harness({ sinkObject: later.sink, storage: first.storage, create: await freshProcess() });
    await second.tick();
    expect(later.got.length).toBeGreaterThan(0);
    expect(later.got[later.got.length - 1].meta).toEqual({ serving: { apiVersion: "2_dual" } });
    second.tracker.dispose();
  });
});

describe("a stored snapshot's meta", () => {
  const stored = (meta: unknown) => {
    const body = { ...SNAPSHOT };
    return { format: 1, current: null, outboxes: { [body.run_id]: { seq: body.seq, body, meta } } };
  };

  it("a well-formed { serving } is kept", () => {
    const { outboxes, problems } = parsePersisted(stored({ serving: { apiVersion: "2", ...SPLIT } }));
    expect(problems).toEqual([]);
    expect(outboxes[0][1].meta).toEqual({ serving: { apiVersion: "2", ...SPLIT } });
  });

  it("a malformed one is dropped and the snapshot kept, so it goes to /onboarding-response", () => {
    for (const meta of [{ serving: { apiVersion: "9" } }, { serving: {} }, { serving: { apiVersion: "2" }, other: 1 }, "2"]) {
      const { outboxes, problems } = parsePersisted(stored(meta));
      expect(outboxes).toHaveLength(1);
      expect(outboxes[0][1].meta).toBeUndefined();
      expect(problems).toHaveLength(1);
    }
  });
});
