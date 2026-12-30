// Onboarding events, schema_version 1: one run snapshot as typed events.
//
// The shape is docs/onboarding-events.schema.json, the normative text
// docs/onboarding-events-contract.md. Each snapshot is turned into every event
// it implies, with ids that depend only on the run and the entry, so sending
// all of them with each snapshot is safe: the warehouse keeps one row per id,
// the latest, and a send that was lost is healed by the next one.

import type { StudioAssignment } from "../core/split";
import type { Answer, OnboardingRunSnapshot, Timestamp } from "./contract";


/** The Studio's draw for this run, and the campaign it was served from, from its v2 routes. All null when it did not say. */
export interface StudioDraw {
  splitId?: string | null;
  splitRevision?: number | null;
  assignment?: StudioAssignment | null;
  campaignId?: string | null;
  campaignRevision?: number | null;
}

export interface OnboardingRunStartedEvent {
  event_id: string;
  type: "onboarding_run_started";
  run_id: string;
  started_at: Timestamp;
  onboarding_key: string;
  onboarding_version: string;
  variant_key: string | null;
  studio_onboarding_id: string | null;
  studio_deployment_id: string | null;
  studio_audience_id: string | null;
  studio_variant_key: string | null;
  split_id: string | null;
  split_revision: number | null;
  assignment: StudioAssignment | null;
  /** The Studio campaign the onboarding was served from. Left out when there was none. */
  campaign_id?: string;
  /** The campaign's revision at the time. Only with `campaign_id`. */
  campaign_revision?: number;
  app_version: string;
  build: string | null;
  os_version: string | null;
  locale: string;
  timezone: string;
  manifest: Array<{ step_key: string; slot?: string }>;
  properties: Record<string, string | number | boolean | null>;
}

export interface OnboardingStepViewedEvent {
  event_id: string;
  type: "onboarding_step_viewed";
  run_id: string;
  ord: number;
  step_key: string;
  slot: string | null;
  entered_at: Timestamp;
  exited_at: Timestamp | null;
}

export interface OnboardingAnsweredEvent {
  event_id: string;
  type: "onboarding_answered";
  run_id: string;
  ord: number;
  step_key: string;
  question_key: string;
  kind: "single" | "multi" | "numeric";
  value: string | string[] | number;
  unit: string | null;
}

export interface OnboardingCompletedEvent {
  event_id: string;
  type: "onboarding_completed";
  run_id: string;
  completed_at: Timestamp;
  steps_seen: number;
  truncated: boolean;
}

export type OnboardingEvent =
  | OnboardingRunStartedEvent
  | OnboardingStepViewedEvent
  | OnboardingAnsweredEvent
  | OnboardingCompletedEvent;

/** The API versions that send these events. */
export type OnboardingEventsApiVersion = "2" | "2_dual";

/** The `/v2/onboarding` body for one snapshot. */
export interface OnboardingEventsBatch {
  schema_version: 1;
  app_id: string;
  platform: "ios" | "android" | "web";
  roca_id: string;
  sent_at: Timestamp;
  library_version?: string;
  api_version?: OnboardingEventsApiVersion;
  events: OnboardingEvent[];
}

const orNull = <T>(v: T | null | undefined): T | null => (v === undefined ? null : v);

/**
 * Every event `snapshot` implies, in a stable order: the run start, then each
 * entry followed by its answers, then the completion when the run is
 * completed. Text answers are left out: they never leave the device this way.
 */
export function toOnboardingEvents(snapshot: OnboardingRunSnapshot, draw: StudioDraw = {}): OnboardingEvent[] {
  const run_id = snapshot.run_id;
  const slots = new Map<string, string>();
  for (const step of snapshot.manifest.steps) if (step.slot !== undefined) slots.set(step.step_key, step.slot);

  const events: OnboardingEvent[] = [
    {
      event_id: run_id,
      type: "onboarding_run_started",
      run_id,
      started_at: snapshot.started_at,
      onboarding_key: snapshot.onboarding.key,
      onboarding_version: snapshot.onboarding.version,
      variant_key: orNull(snapshot.onboarding.variant_key),
      studio_onboarding_id: orNull(snapshot.studio?.onboarding_id),
      studio_deployment_id: orNull(snapshot.studio?.deployment_id),
      studio_audience_id: orNull(snapshot.studio?.audience_id),
      studio_variant_key: orNull(snapshot.studio?.variant_key),
      split_id: orNull(draw.splitId),
      split_revision: orNull(draw.splitRevision),
      assignment: orNull(draw.assignment),
      // Only when served from a campaign: without one the event keeps its earlier bytes.
      ...(draw.campaignId != null ? { campaign_id: draw.campaignId } : {}),
      ...(draw.campaignId != null && draw.campaignRevision != null ? { campaign_revision: draw.campaignRevision } : {}),
      app_version: snapshot.context.app_version,
      build: snapshot.context.build,
      os_version: snapshot.context.os_version,
      locale: snapshot.context.locale,
      timezone: snapshot.context.timezone,
      manifest: snapshot.manifest.steps.map((s) => (s.slot === undefined ? { step_key: s.step_key } : { step_key: s.step_key, slot: s.slot })),
      properties: { ...(snapshot.properties ?? {}) },
    },
  ];

  snapshot.steps.forEach((entry, ord) => {
    events.push({
      event_id: `${run_id}:s${ord}`,
      type: "onboarding_step_viewed",
      run_id,
      ord,
      step_key: entry.step_key,
      slot: slots.get(entry.step_key) ?? null,
      entered_at: entry.entered_at,
      exited_at: entry.exited_at,
    });
    for (const answer of entry.answers) {
      const event = toAnswered(run_id, ord, entry.step_key, answer);
      if (event) events.push(event);
    }
  });

  if (snapshot.status === "completed") {
    events.push({
      event_id: `${run_id}:c`,
      type: "onboarding_completed",
      run_id,
      completed_at: snapshot.completed_at,
      steps_seen: snapshot.steps.length,
      truncated: snapshot.truncated === true,
    });
  }
  return events;
}

function toAnswered(run_id: string, ord: number, step_key: string, answer: Answer): OnboardingAnsweredEvent | null {
  const base = { event_id: `${run_id}:a${ord}:${answer.question_key}`, type: "onboarding_answered" as const, run_id, ord, step_key, question_key: answer.question_key };
  switch (answer.kind) {
    case "single":
      return { ...base, kind: "single", value: answer.value, unit: null };
    case "multi":
      return { ...base, kind: "multi", value: [...answer.value], unit: null };
    case "numeric":
      return { ...base, kind: "numeric", value: answer.value, unit: answer.unit ?? null };
    default:
      return null;
  }
}

/** The `/v2/onboarding` body for one snapshot. `sent_at` is the snapshot's own, so a retry sends the same bytes. */
export function toOnboardingEventsBatch(
  snapshot: OnboardingRunSnapshot,
  identity: { appId: string; rocaId: string; apiVersion?: OnboardingEventsApiVersion },
  draw: StudioDraw = {},
): OnboardingEventsBatch {
  const batch: OnboardingEventsBatch = {
    schema_version: 1,
    app_id: identity.appId,
    platform: snapshot.context.platform,
    roca_id: identity.rocaId,
    sent_at: snapshot.sent_at,
    events: toOnboardingEvents(snapshot, draw),
  };
  if (snapshot.context.library_version !== undefined) batch.library_version = snapshot.context.library_version;
  if (identity.apiVersion !== undefined) batch.api_version = identity.apiVersion;
  return batch;
}
