// Contract v1.2: the Studio split a paywall was served from. A label on the
// presentation: it is sent as given, and a bad one never costs the snapshot.
import { describe, expect, it } from "vitest";
import { createPaywallTracker, memoryStorage, type PaywallPresentationInfo, type PaywallPresentationSnapshot } from "../src/paywall";
import { SPLIT_SHOWN } from "../docs/paywall-presentation.examples";
import { ManualTime, MemorySink } from "./fakes";
import { CONTEXT } from "./harness";
import { acceptPresentation, assertPresentationConformant } from "./paywall-contract";

const STUDIO: PaywallPresentationInfo = {
  moment: "m", paywallId: "p", audienceId: null, renderMode: "custom", billing: "store", surface: "present", variantKey: "b", deploymentId: "d-1",
};
const SPLIT = { splitId: "7d0c3b52-90a4-4f0e-b1c8-2f5a6d7e8b90", splitRevision: 2, assignment: "split" } as const;
const PLAIN = '{"moment_key":"m","paywall_id":"p","audience_id":null,"render_mode":"custom","billing":"store","variant_key":"b","deployment_id":"d-1"}';

function setup(storage = memoryStorage(), respond: "accepted" | "transient" = "accepted") {
  const time = new ManualTime();
  const sink = new MemorySink<PaywallPresentationSnapshot>();
  sink.respond = () => ({ outcome: respond });
  const diagnostics: { code: string; message: string }[] = [];
  const tracker = createPaywallTracker({
    sink, storage, context: CONTEXT, clock: time.clock, timers: time.timers, uuid: () => "0192f1a2-7c3d-7e4f-8a5b-6c7d8e9f0a1b",
    onDiagnostic: (d) => diagnostics.push({ code: d.code, message: d.message }),
  });
  return { time, sink, diagnostics, tracker, storage };
}

async function run(info: unknown) {
  const env = setup();
  const h = env.tracker.start(info as PaywallPresentationInfo);
  expect(h).toBeDefined();
  h!.shown();
  h!.end({ status: "purchased", transaction: { originalTransactionIdentifier: "1" } });
  await env.time.advance(0);
  const received = env.sink.received;
  for (const s of received) assertPresentationConformant(s);
  return { received, last: received[received.length - 1], codes: env.diagnostics.map((d) => d.code), diagnostics: env.diagnostics };
}

describe("contract v1.2: the split of a Studio-served paywall", () => {
  it("is sent on every snapshot, after the existing keys", async () => {
    const { received, codes } = await run({ ...STUDIO, ...SPLIT });
    expect(received.length).toBeGreaterThan(1);
    for (const s of received) {
      expect(JSON.stringify(s.paywall)).toBe(`${PLAIN.slice(0, -1)},"split_id":"${SPLIT.splitId}","split_revision":2,"assignment":"split"}`);
    }
    expect(codes).toEqual([]);
  });

  it.each(["single", "no_id"] as const)("%s is sent alone when the ids are null", async (assignment) => {
    const { last, codes } = await run({ ...STUDIO, splitId: null, splitRevision: null, assignment });
    expect(last.paywall).toMatchObject({ assignment });
    expect(last.paywall).not.toHaveProperty("split_id");
    expect(last.paywall).not.toHaveProperty("split_revision");
    expect(codes).toEqual([]);
  });

  it("no_id may name the split whose Control was served", async () => {
    const { last } = await run({ ...STUDIO, ...SPLIT, assignment: "no_id" });
    expect(last.paywall).toMatchObject({ split_id: SPLIT.splitId, split_revision: 2, assignment: "no_id" });
  });

  it.each([
    ["not passed", {}],
    ["all null", { splitId: null, splitRevision: null, assignment: null }],
    ["all undefined", { splitId: undefined, splitRevision: undefined, assignment: undefined }],
  ])("%s: the whole snapshot has the same bytes as without them", async (_, extra) => {
    const a = await run(STUDIO);
    const b = await run({ ...STUDIO, ...extra });
    expect(JSON.stringify(b.received)).toBe(JSON.stringify(a.received));
    expect(JSON.stringify(b.last.paywall)).toBe(PLAIN);
    expect(b.codes).toEqual([]);
  });

  it.each([
    ["split without an id", { splitRevision: 2, assignment: "split" }],
    ["split without a revision", { splitId: "s", assignment: "split" }],
    ["split with neither", { assignment: "split" }],
    ["single with an id and no revision", { splitId: "s", assignment: "single" }],
    ["ids without an assignment", { splitId: "s", splitRevision: 1 }],
    ["an unknown assignment", { ...SPLIT, assignment: "holdout" }],
    ["an empty id", { ...SPLIT, splitId: "" }],
    ["an id over 128 bytes", { ...SPLIT, splitId: "é".repeat(65) }],
    ["an id with a NUL", { ...SPLIT, splitId: "a\u0000" }],
    ["a numeric id", { ...SPLIT, splitId: 7 }],
    ["revision 0", { ...SPLIT, splitRevision: 0 }],
    ["a fractional revision", { ...SPLIT, splitRevision: 1.5 }],
    ["a text revision", { ...SPLIT, splitRevision: "2" }],
    ["a revision over 32 bits", { ...SPLIT, splitRevision: 2 ** 31 }],
  ])("%s: all three are left out with a warning, and the purchase is still sent", async (_, extra) => {
    const { last, codes } = await run({ ...STUDIO, ...extra });
    expect(JSON.stringify(last.paywall)).toBe(PLAIN);
    expect(last.outcome?.status).toBe("purchased");
    expect(codes).toEqual(["split-dropped"]);
  });

  it.each([
    ["external", { provider: "external", placement: "x", externalPaywallId: "y" }],
    ["native", { provider: "native", externalPaywallId: "y" }],
  ])("%s: a split is ignored with a warning", async (provider, extra) => {
    const { last, diagnostics } = await run({ ...STUDIO, ...extra, ...SPLIT });
    expect(last.provider).toBe(provider);
    expect(last.paywall).not.toHaveProperty("split_id");
    expect(last.paywall).not.toHaveProperty("assignment");
    expect(diagnostics).toEqual([expect.objectContaining({ code: "split-dropped", message: expect.stringContaining(provider) })]);
  });

  it("a presentation resent after a relaunch carries the same split", async () => {
    const storage = memoryStorage();
    const first = setup(storage, "transient");
    first.tracker.start({ ...STUDIO, ...SPLIT })!.shown();
    await first.time.advance(0);
    await first.tracker.idle();
    first.tracker.dispose();
    const second = setup(storage);
    await second.tracker.idle();
    await second.time.advance(0);
    expect(second.sink.received).toHaveLength(1);
    expect(second.sink.received[0].paywall).toMatchObject({ split_id: SPLIT.splitId, split_revision: 2, assignment: "split" });
  });
});

describe("contract v1.2: what the ingest answers", () => {
  const withSplit = (over: Record<string, unknown>) => ({ ...SPLIT_SHOWN, seq: 3, paywall: { ...SPLIT_SHOWN.paywall, ...over } });

  it("a later snapshot with another split, or none, is accepted; the rest of paywall stays immutable", () => {
    expect(acceptPresentation(SPLIT_SHOWN, withSplit({}))).toBe("accepted");
    expect(acceptPresentation(SPLIT_SHOWN, withSplit({ split_revision: 3 }))).toBe("accepted");
    expect(acceptPresentation(SPLIT_SHOWN, withSplit({ paywall_id: "other" }))).toBe("rejected");
  });

  it.each([{ split_revision: 0 }, { split_id: undefined }, { assignment: "other" }, { assignment: undefined }])("a bad split (%j) does not cost the snapshot", (over) => {
    expect(acceptPresentation(null, withSplit(over))).toBe("accepted");
  });

  it("anything else that is wrong is still rejected", () => {
    expect(acceptPresentation(null, withSplit({ price: 1 }))).toBe("rejected");
    expect(acceptPresentation(null, withSplit({ price: 1, split_revision: 0 }))).toBe("rejected");
  });
});
