import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { KITCHEN_SINK, IN_FLOW_VARIANT, OVERFLOW, WORKED_EXAMPLES } from "../docs/onboarding-run.examples";
import type { OnboardingRunSnapshot } from "../src/onboarding/contract";
import { toOnboardingEvents, toOnboardingEventsBatch } from "../src/onboarding/events";
import { DOCS } from "./contract";
import { unsupportedKeywords, validate } from "./miniJsonSchema";

const schema = JSON.parse(fs.readFileSync(path.join(DOCS, "onboarding-events.schema.json"), "utf8"));
const RUN = "0f8fad5b-d9cb-469f-a165-70867728950e";

const ALL_EXAMPLES: OnboardingRunSnapshot[] = [
  ...KITCHEN_SINK,
  IN_FLOW_VARIANT,
  OVERFLOW,
  ...Object.values(WORKED_EXAMPLES).flatMap((w) => w.runs),
].map((r) => r.payload);

const snapshot = (over: Partial<OnboardingRunSnapshot> = {}): OnboardingRunSnapshot =>
  ({
    schema_version: 1,
    run_id: RUN,
    seq: 3,
    status: "in_progress",
    started_at: "2026-01-10T09:00:00.000Z",
    completed_at: null,
    sent_at: "2026-01-10T09:00:20.000Z",
    onboarding: { key: "main-flow", version: "7" },
    studio: { onboarding_id: "42", deployment_id: "9", audience_id: "3", variant_key: "main" },
    context: { app_version: "2.4.0", build: "412", platform: "ios", os_version: "18.1", locale: "fr-FR", timezone: "Europe/Paris", library_version: "0.16.0" },
    manifest: { steps: [{ step_key: "welcome" }, { step_key: "goal", slot: "q1" }, { step_key: "age" }, { step_key: "name" }] },
    steps: [
      { step_key: "welcome", entered_at: "2026-01-10T09:00:00.000Z", exited_at: "2026-01-10T09:00:05.000Z", answers: [] },
      {
        step_key: "goal",
        entered_at: "2026-01-10T09:00:05.000Z",
        exited_at: "2026-01-10T09:00:10.000Z",
        answers: [{ question_key: "goal", kind: "multi", value: ["sleep", "focus"] }],
      },
      {
        step_key: "age",
        entered_at: "2026-01-10T09:00:10.000Z",
        exited_at: "2026-01-10T09:00:15.000Z",
        answers: [{ question_key: "age", kind: "numeric", value: 34, unit: "years" }],
      },
      {
        step_key: "name",
        entered_at: "2026-01-10T09:00:15.000Z",
        exited_at: null,
        answers: [{ question_key: "name", kind: "text", value: "Ada" }],
      },
    ],
    ...over,
  }) as OnboardingRunSnapshot;

describe("onboarding events schema", () => {
  it("uses only keywords the test validator enforces", () => {
    expect(unsupportedKeywords(schema)).toEqual([]);
  });

  it("every example run gives a batch the schema accepts", () => {
    for (const s of ALL_EXAMPLES) {
      const batch = toOnboardingEventsBatch(s, { appId: "com.example.app", rocaId: "roca-1", apiVersion: "2" });
      expect(validate(schema, batch)).toEqual([]);
    }
  });

  it("refuses an unknown field and an unknown event type", () => {
    const batch = toOnboardingEventsBatch(snapshot(), { appId: "a", rocaId: "r" });
    expect(validate(schema, { ...batch, extra: 1 })).not.toEqual([]);
    expect(validate(schema, { ...batch, events: [{ ...batch.events[0], type: "onboarding_other" }] })).not.toEqual([]);
  });
});

describe("toOnboardingEvents", () => {
  it("gives the run start, each entry, its non-text answers, in order, with deterministic ids", () => {
    const events = toOnboardingEvents(snapshot());
    expect(events.map((e) => e.event_id)).toEqual([
      RUN,
      `${RUN}:s0`,
      `${RUN}:s1`,
      `${RUN}:a1:goal`,
      `${RUN}:s2`,
      `${RUN}:a2:age`,
      `${RUN}:s3`,
    ]);
    expect(events.some((e) => e.type === "onboarding_answered" && e.question_key === "name")).toBe(false);
    expect(JSON.stringify(events)).not.toContain("Ada");
  });

  it("carries the Studio links and the slot, and the draw when given", () => {
    const [start, , goal] = toOnboardingEvents(snapshot(), { splitId: "s-1", splitRevision: 4, assignment: "split" });
    expect(start).toMatchObject({
      studio_onboarding_id: "42",
      studio_deployment_id: "9",
      studio_audience_id: "3",
      studio_variant_key: "main",
      split_id: "s-1",
      split_revision: 4,
      assignment: "split",
      variant_key: null,
    });
    expect(goal).toMatchObject({ type: "onboarding_step_viewed", slot: "q1" });
    const [plain] = toOnboardingEvents(snapshot({ studio: undefined }));
    expect(plain).toMatchObject({ studio_onboarding_id: null, split_id: null, split_revision: null, assignment: null });
  });

  it("adds the completion for a completed run only", () => {
    expect(toOnboardingEvents(snapshot()).some((e) => e.type === "onboarding_completed")).toBe(false);
    const done = snapshot({ status: "completed", completed_at: "2026-01-10T09:00:30.000Z" } as Partial<OnboardingRunSnapshot>);
    expect(toOnboardingEvents(done).at(-1)).toEqual({
      event_id: `${RUN}:c`,
      type: "onboarding_completed",
      run_id: RUN,
      completed_at: "2026-01-10T09:00:30.000Z",
      steps_seen: 4,
      truncated: false,
    });
  });

  it("is the same for the same snapshot, so a retry sends the same bytes", () => {
    const id = { appId: "a", rocaId: "r", apiVersion: "2_dual" as const };
    expect(JSON.stringify(toOnboardingEventsBatch(snapshot(), id))).toBe(JSON.stringify(toOnboardingEventsBatch(snapshot(), id)));
  });

  it("a later snapshot repeats the earlier events, with the step's exit filled in", () => {
    const early = toOnboardingEvents(snapshot({ steps: snapshot().steps.slice(0, 1).map((e) => ({ ...e, exited_at: null })) }));
    const late = toOnboardingEvents(snapshot());
    const ids = new Set(late.map((e) => e.event_id));
    expect(early.every((e) => ids.has(e.event_id))).toBe(true);
    expect(late.find((e) => e.event_id === `${RUN}:s0`)).toMatchObject({ exited_at: "2026-01-10T09:00:05.000Z" });
  });
});
