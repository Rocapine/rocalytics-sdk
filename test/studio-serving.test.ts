// How the Studio served an onboarding (apiVersion, splitId, splitRevision,
// assignment, campaignId, campaignRevision): kept with the run, and never in its snapshot.
import { describe, expect, it } from "vitest";
import type { StartOptions } from "../src/onboarding";
import { validateStart } from "../src/onboarding/input";
import { parsePersisted } from "../src/onboarding/persisted";
import { IDENTITY, MANIFEST, freshProcess, harness } from "./harness";

const LINKS = { onboardingId: "87", deploymentId: "412", audienceId: "9", variantKey: "main" };
const SERVING = { apiVersion: "2", splitId: "s-1", splitRevision: 4, assignment: "split", campaignId: "c-1", campaignRevision: 3 } as const;
const options = (studio: unknown, extra: object = {}) => ({ ...extra, studio, manifest: MANIFEST }) as unknown as StartOptions;
const storedRun = (h: ReturnType<typeof harness>) => JSON.parse(Object.values(h.storage.dump())[0]).current;

/** One full run with a fixed run id; the bytes of every send. */
async function bytes(studio: unknown) {
  let n = 0;
  const h = harness({ uuid: () => `00000000-0000-4000-8000-${String(++n).padStart(12, "0")}` });
  const run = h.tracker.start(options(studio));
  run.enterStep("welcome");
  await h.tick();
  run.complete();
  await h.tick();
  expect(h.sink.received.length).toBeGreaterThan(1);
  h.tracker.dispose();
  return { sent: JSON.stringify(h.sink.received), codes: h.diagnostics.map((d) => d.code) };
}

describe("studio.apiVersion, the split and the campaign", () => {
  it("the run sends the same bytes with all of them as without", async () => {
    const plain = await bytes(LINKS);
    const served = await bytes({ ...LINKS, ...SERVING });
    expect(served).toEqual(plain);
  });

  it("are stored with the run, and a run without them stores nothing new", async () => {
    const h = harness();
    h.tracker.start(options({ ...LINKS, ...SERVING })).enterStep("welcome");
    await h.tick();
    expect(storedRun(h).serving).toEqual(SERVING);
    h.tracker.dispose();

    const plain = harness();
    plain.tracker.start(options({ ...LINKS, apiVersion: null, splitId: null, splitRevision: null, assignment: null, campaignId: null, campaignRevision: null })).enterStep("welcome");
    await plain.tick();
    expect(storedRun(plain)).not.toHaveProperty("serving");
    expect(plain.diagnostics).toEqual([]);
  });

  it("survive an app kill, and resume ignores them when it compares the onboarding", async () => {
    const first = harness();
    first.tracker.start(options({ ...LINKS, ...SERVING })).enterStep("welcome");
    await first.tick();
    first.kill();
    const second = harness({ storage: first.storage, time: first.time, create: await freshProcess() });
    // The Studio now answers another revision: still the same run, as first served.
    const run = await second.tracker.resume(options({ ...LINKS, ...SERVING, splitRevision: 5, campaignRevision: 4 }));
    expect(run).not.toBeNull();
    await second.tick();
    expect(storedRun(second).serving).toEqual(SERVING);
  });

  it("do not make a run Studio-served", () => {
    const r = validateStart(options(SERVING, { onboarding: { ...IDENTITY, variantKey: "short" } }));
    expect(r).toMatchObject({ ok: true, value: { onboarding: { key: "main", version: "3", variant_key: "short" }, studio: undefined, serving: SERVING, warnings: [] } });
  });

  it.each([
    ["a bad split revision keeps the API version and the campaign", { ...SERVING, splitRevision: 0 }, { apiVersion: "2", campaignId: "c-1", campaignRevision: 3 }, ["split-dropped"]],
    ["a split without its id", { assignment: "split" }, undefined, ["split-dropped"]],
    ["a bad API version keeps the split", { ...SERVING, apiVersion: 2 }, { splitId: "s-1", splitRevision: 4, assignment: "split", campaignId: "c-1", campaignRevision: 3 }, ["api-version-dropped"]],
    ["a bad campaign keeps the split", { ...SERVING, campaignRevision: 0 }, { apiVersion: "2", splitId: "s-1", splitRevision: 4, assignment: "split" }, ["campaign-dropped"]],
    ["a campaign revision without its campaign", { campaignRevision: 3 }, undefined, ["campaign-dropped"]],
    ["a campaign alone", { campaignId: "c-1" }, { campaignId: "c-1" }, []],
    ["single with null ids", { apiVersion: "2_dual", splitId: null, splitRevision: null, assignment: "single" }, { apiVersion: "2_dual", assignment: "single" }, []],
  ])("%s: the run still starts", (_, input, serving, codes) => {
    const r = validateStart(options({ ...LINKS, ...input }));
    if (!r.ok) throw new Error(r.errors.join());
    expect(r.value.serving).toEqual(serving);
    expect(r.value.warnings.map(([c]) => c)).toEqual(codes);
  });

  it.each([null, "x", {}, { ...SERVING, splitRevision: -1 }, { ...SERVING, campaignId: "" }, { apiVersion: "3" }])("a malformed stored value (%j) is dropped, and the run kept", async (serving) => {
    const h = harness();
    h.tracker.start(options(LINKS)).enterStep("welcome");
    await h.tick();
    const stored = JSON.parse(Object.values(h.storage.dump())[0]);
    const parsed = parsePersisted({ ...stored, current: { ...stored.current, serving } });
    expect(parsed.current).toEqual(stored.current);
    expect(parsed.problems).toEqual(["how the stored run was served is malformed"]);
  });
});
