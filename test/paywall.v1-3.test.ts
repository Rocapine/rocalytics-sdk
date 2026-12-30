// Contract v1.3: the Studio campaign a paywall was served from. A label on the
// presentation, judged apart from the split: neither costs the other.
import { describe, expect, it } from "vitest";
import { createPaywallTracker, memoryStorage, type PaywallPresentationInfo, type PaywallPresentationSnapshot } from "../src/paywall";
import { CAMPAIGN_SHOWN } from "../docs/paywall-presentation.examples";
import { ManualTime, MemorySink } from "./fakes";
import { CONTEXT } from "./harness";
import { acceptPresentation, assertPresentationConformant } from "./paywall-contract";

const STUDIO: PaywallPresentationInfo = {
  moment: "m", paywallId: "p", audienceId: null, renderMode: "custom", billing: "store", surface: "present", variantKey: "b", deploymentId: "d-1",
};
const SPLIT = { splitId: "s-1", splitRevision: 2, assignment: "split" } as const;
const CAMPAIGN = { campaignId: "c-1", campaignRevision: 4 };
const PLAIN = '{"moment_key":"m","paywall_id":"p","audience_id":null,"render_mode":"custom","billing":"store","variant_key":"b","deployment_id":"d-1"}';
const WITH_SPLIT = `${PLAIN.slice(0, -1)},"split_id":"s-1","split_revision":2,"assignment":"split"}`;

function setup(storage = memoryStorage(), respond: "accepted" | "transient" = "accepted") {
  const time = new ManualTime();
  const sink = new MemorySink<PaywallPresentationSnapshot>();
  sink.respond = () => ({ outcome: respond });
  const codes: string[] = [];
  const tracker = createPaywallTracker({
    sink, storage, context: CONTEXT, clock: time.clock, timers: time.timers, uuid: () => "0192f1a2-7c3d-7e4f-8a5b-6c7d8e9f0a1b",
    onDiagnostic: (d) => codes.push(d.code),
  });
  return { time, sink, codes, tracker };
}

async function run(info: unknown) {
  const env = setup();
  const h = env.tracker.start(info as PaywallPresentationInfo)!;
  h.shown();
  h.end({ status: "purchased", transaction: { originalTransactionIdentifier: "1" } });
  await env.time.advance(0);
  for (const s of env.sink.received) assertPresentationConformant(s);
  return { received: env.sink.received, last: env.sink.received.at(-1)!, codes: env.codes };
}

describe("contract v1.3: the campaign of a Studio-served paywall", () => {
  it("is sent on every snapshot, after the split", async () => {
    const { received, codes } = await run({ ...STUDIO, ...SPLIT, ...CAMPAIGN });
    expect(received.length).toBeGreaterThan(1);
    for (const s of received) expect(JSON.stringify(s.paywall)).toBe(`${WITH_SPLIT.slice(0, -1)},"campaign_id":"c-1","campaign_revision":4}`);
    expect(codes).toEqual([]);
  });

  it("goes without a split, and without a revision", async () => {
    const { last, codes } = await run({ ...STUDIO, campaignId: "c-1", campaignRevision: null });
    expect(JSON.stringify(last.paywall)).toBe(`${PLAIN.slice(0, -1)},"campaign_id":"c-1"}`);
    expect(codes).toEqual([]);
  });

  it.each([
    ["null", { campaignId: null, campaignRevision: null }],
    ["undefined", { campaignId: undefined, campaignRevision: undefined }],
  ])("%s: the whole snapshot has the same bytes as without it", async (_, extra) => {
    const a = await run({ ...STUDIO, ...SPLIT });
    const b = await run({ ...STUDIO, ...SPLIT, ...extra });
    expect(JSON.stringify(b.received)).toBe(JSON.stringify(a.received));
    expect(b.codes).toEqual([]);
  });

  it.each([
    ["a revision without its campaign", { campaignRevision: 4 }],
    ["an empty id", { campaignId: "" }],
    ["an id over 128 bytes", { campaignId: "é".repeat(65) }],
    ["an id with a NUL", { campaignId: "a\u0000" }],
    ["a numeric id", { campaignId: 7 }],
    ["revision 0", { ...CAMPAIGN, campaignRevision: 0 }],
    ["a text revision", { ...CAMPAIGN, campaignRevision: "4" }],
    ["a revision over 32 bits", { ...CAMPAIGN, campaignRevision: 2 ** 31 }],
  ])("%s: the campaign is left out with a warning, the split and the purchase are kept", async (_, extra) => {
    const { last, codes } = await run({ ...STUDIO, ...SPLIT, ...extra });
    expect(JSON.stringify(last.paywall)).toBe(WITH_SPLIT);
    expect(last.outcome?.status).toBe("purchased");
    expect(codes).toEqual(["campaign-dropped"]);
  });

  it("a bad split keeps the campaign", async () => {
    const { last, codes } = await run({ ...STUDIO, ...SPLIT, splitRevision: 0, ...CAMPAIGN });
    expect(last.paywall).toMatchObject({ campaign_id: "c-1", campaign_revision: 4 });
    expect(last.paywall).not.toHaveProperty("split_id");
    expect(codes).toEqual(["split-dropped"]);
  });

  it("is ignored with a warning on a paywall the Studio did not serve", async () => {
    const { last, codes } = await run({ ...STUDIO, provider: "native", externalPaywallId: "y", ...CAMPAIGN });
    expect(last.paywall).not.toHaveProperty("campaign_id");
    expect(codes).toEqual(["campaign-dropped"]);
  });

  it("a presentation resent after a relaunch carries the same campaign", async () => {
    const storage = memoryStorage();
    const first = setup(storage, "transient");
    first.tracker.start({ ...STUDIO, ...CAMPAIGN })!.shown();
    await first.time.advance(0);
    await first.tracker.idle();
    first.tracker.dispose();
    const second = setup(storage);
    await second.tracker.idle();
    await second.time.advance(0);
    expect(second.sink.received).toHaveLength(1);
    expect(second.sink.received[0].paywall).toMatchObject({ campaign_id: "c-1", campaign_revision: 4 });
  });
});

describe("contract v1.3: what the ingest answers", () => {
  const over = (o: Record<string, unknown>) => ({ ...CAMPAIGN_SHOWN, seq: 3, paywall: { ...CAMPAIGN_SHOWN.paywall, ...o } });

  it("another campaign on a later snapshot is accepted: the first one is pinned", () => {
    expect(acceptPresentation(CAMPAIGN_SHOWN, over({ campaign_revision: 5 }))).toBe("accepted");
    expect(acceptPresentation(CAMPAIGN_SHOWN, over({ campaign_id: undefined, campaign_revision: undefined }))).toBe("accepted");
    expect(acceptPresentation(CAMPAIGN_SHOWN, over({ paywall_id: "other" }))).toBe("rejected");
  });

  it.each([{ campaign_revision: 0 }, { campaign_id: undefined }, { campaign_id: "" }, { campaign_revision: 0, split_revision: 0 }])("a bad campaign (%j) does not cost the snapshot", (o) => {
    expect(acceptPresentation(null, over(o))).toBe("accepted");
    expect(acceptPresentation(null, over({ ...o, price: 1 }))).toBe("rejected");
  });
});
