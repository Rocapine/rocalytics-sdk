import type { SendMeta, SinkResult, Sink } from "../core/sink";
import type { OnboardingEventsApiVersion, StudioDraw } from "../onboarding/events";
import type { Answer, OnboardingRunSnapshot } from "../onboarding/contract";
import type { RocalyticsClient } from "./client";
import type { OnboardingMetadata, OnboardingResponsePayload, OnboardingRunRequestBody, OnboardingStepAnswers } from "./types";

/**
 * The body `/onboarding-response` gets for one snapshot: the contract v1
 * snapshot at the top level, so an ingest that reads v1 stores it as its own
 * run, keyed by `run_id`, plus the pre-v1 `responses` and
 * `onboarding_metadata` from `toOnboardingResponsePayload`, so an ingest that
 * reads only the pre-v1 shape (which 400s a body with no `responses`) stores
 * it as before. A v1 ingest drops those two keys before it checks the
 * snapshot, as the contract's schema is closed.
 *
 * - `sent_at` is the pre-v1 one (the run's latest recorded timestamp plus
 *   `seq` milliseconds), as the body has one `sent_at` and the pre-v1 ingest
 *   needs it to rise with every send. v1 reads `sent_at` as advisory only.
 * - The pre-v1 keys are always there, even when they take the body past the
 *   contract's 256 KiB: the pre-v1 ingest answers a body without `responses`
 *   400 with no outcome, which the tracker retries for ever, and a v1 ingest
 *   strips them before it measures the snapshot.
 * - It depends on the snapshot alone, so a retry resends the identical body.
 */
export function toOnboardingRunBody(snapshot: OnboardingRunSnapshot): OnboardingRunRequestBody {
  const legacy = toOnboardingResponsePayload(snapshot);
  return { ...snapshot, sent_at: legacy.sent_at, onboarding_metadata: legacy.onboarding_metadata, responses: legacy.responses };
}

/**
 * A v1 onboarding run snapshot in the pre-v1 `/onboarding-response` shape,
 * which is the onboarding payload the Rocalytics ingest read before contract
 * v1, and which `toOnboardingRunBody` sends alongside the snapshot. The keys
 * follow docs/onboarding-run-contract.md, section 9, which is how the ingest
 * reads such a payload back into a run.
 *
 * - Each entry is a response: `step_key` becomes `step_id`, timestamps are kept.
 * - Answers become `{ [question_key]: value }`. A numeric answer's `unit` has
 *   no place in that shape and is dropped.
 * - `onboarding_metadata` carries the keys section 9 reads: `onboardingId`
 *   (the Studio onboarding) or, with none, `onboarding_id` (the onboarding
 *   key, as a hand-coded sender sets it), `audienceId`, `deployment_id`,
 *   `locale` (from the run's context) and `draft: true` for a draft. It also
 *   carries `onboarding_key`, `onboarding_version`, `variant_key` (the app's
 *   in-flow variant), `studio_variant_key` (the served Studio variant),
 *   `run_id` and `seq`, which section 9 does not read.
 * - `sent_at` is NOT the device's send time. The ingest keeps one snapshot
 *   per sender and replaces it only when the incoming `sent_at` is strictly
 *   later, answering 2xx either way, so two sends in one millisecond, or a
 *   device clock stepping back, would drop a snapshot (the completion
 *   included) while it reads as delivered. So `sent_at` is the run's latest
 *   recorded timestamp plus `seq` milliseconds. A snapshot only ever adds
 *   timestamps to the one before it and `seq` rises with every send, so this
 *   strictly increases across a run's sends whatever the device clock does.
 *   Only within a run: the ingest keeps one row per sender, so after the
 *   clock steps back between runs, a later run's snapshots can still be
 *   dropped while answered 2xx, as pre-v1 reporting already could.
 *   It depends on the snapshot alone, so a retry, even after a relaunch,
 *   resends the identical body.
 */
export function toOnboardingResponsePayload(snapshot: OnboardingRunSnapshot): OnboardingResponsePayload {
  const metadata: OnboardingMetadata = {};
  const set = (key: string, value: unknown) => {
    if (value !== undefined && value !== null) metadata[key] = value;
  };
  const studioOnboardingId = snapshot.studio?.onboarding_id;
  if (studioOnboardingId != null) set("onboardingId", studioOnboardingId);
  else set("onboarding_id", snapshot.onboarding.key);
  set("audienceId", snapshot.studio?.audience_id);
  set("deployment_id", snapshot.studio?.deployment_id);
  set("locale", snapshot.context.locale);
  if (snapshot.onboarding.version === "draft") set("draft", true);
  set("onboarding_key", snapshot.onboarding.key);
  set("onboarding_version", snapshot.onboarding.version);
  set("variant_key", snapshot.onboarding.variant_key);
  // The served Studio variant, under its own key: never `variant_key`, which is
  // the app's in-flow variant above.
  set("studio_variant_key", snapshot.studio?.variant_key);
  set("run_id", snapshot.run_id);
  set("seq", snapshot.seq);
  return {
    onboarding_metadata: metadata,
    sent_at: new Date(latestRecorded(snapshot) + snapshot.seq).toISOString(),
    responses: snapshot.steps.map((entry) => ({
      step_id: entry.step_key,
      entered_at: entry.entered_at,
      exited_at: entry.exited_at,
      answers: toAnswers(entry.answers),
    })),
  };
}

/** The latest timestamp the run has recorded: its start, entries, exits and completion. Not `sent_at`. */
function latestRecorded(snapshot: OnboardingRunSnapshot): number {
  let latest = Date.parse(snapshot.started_at);
  const consider = (ts: string | null) => {
    if (ts !== null) latest = Math.max(latest, Date.parse(ts));
  };
  for (const entry of snapshot.steps) {
    consider(entry.entered_at);
    consider(entry.exited_at);
  }
  consider(snapshot.completed_at);
  return latest;
}

function toAnswers(answers: Answer[]): OnboardingStepAnswers {
  const out: OnboardingStepAnswers = {};
  for (const answer of answers) out[answer.question_key] = Array.isArray(answer.value) ? [...answer.value] : answer.value;
  return out;
}

/**
 * Reads an `/onboarding-response` answer as a sink outcome. The endpoint
 * answers success with a 2xx and no body, so a 2xx is accepted. Otherwise,
 * as the contract's section 5 requires, only a body that says
 * `{"outcome": "rejected"}` is permanent: every other status, whatever its
 * body, is transient and the snapshot is retried.
 */
export function rocalyticsOutcome(status: number, body?: unknown): SinkResult {
  if (status >= 200 && status < 300) return { outcome: "accepted" };
  if (body && typeof body === "object" && (body as { outcome?: unknown }).outcome === "rejected") {
    const reason = (body as { reason?: unknown }).reason;
    return typeof reason === "string" ? { outcome: "rejected", reason } : { outcome: "rejected" };
  }
  return { outcome: "transient", reason: `status ${status}` };
}

/**
 * A sink for the onboarding run tracker (`@rocapine/rocalytics-sdk/onboarding`)
 * that delivers each snapshot to Rocalytics through `client`, as a run body:
 * the v1 snapshot plus the pre-v1 keys (see `toOnboardingRunBody`). A run the
 * Studio served under API version 2 goes to `/v2/onboarding` as typed events
 * instead, and one served under 2_dual to both (`routesOf`).
 *
 * Once a completed snapshot is accepted, the sink also sends the
 * `onboarding_completed` event, which is where consumers of the pre-v1 data
 * read completion from. It is deduplicated per device, like any `track`
 * event; if it fails, the send is transient, so the tracker's retry sends it.
 *
 * An ingest that reads v1 keeps each run apart, by `run_id`. One that reads
 * only the pre-v1 shape keeps one onboarding snapshot per roca id, so a new
 * run replaces the previous one there. Either way an app should report a flow
 * through this sink or through `client.trackOnboarding`, not both.
 *
 * While the client is inert every send is transient: the tracker keeps the
 * snapshot, persisted when it has storage, for a launch where the client works.
 *
 * Its `destination` is the client's `onboardingRunDestination`.
 */
export function createRocalyticsOnboardingSink(client: RocalyticsClient): Sink<OnboardingRunSnapshot> {
  return { destination: client.onboardingRunDestination, send: (snapshot, meta) => client.sendOnboardingRun(snapshot, meta) };
}

/** What a run sent to `/v2/onboarding` carries beside its events. */
export interface V2Route {
  apiVersion: OnboardingEventsApiVersion;
  draw: StudioDraw;
}

/**
 * Where a run's snapshots go, from how the Studio served it (the tracker's
 * `meta.serving`, fixed when the run started, so a run keeps its version):
 *
 * - no `apiVersion`, or `1`: `/onboarding-response` only, as before 2.
 * - `2_dual`: both, `/onboarding-response` and `/v2/onboarding`.
 * - `2`: `/v2/onboarding` only.
 *
 * A malformed `meta` reads as version 1, which every Studio version accepts.
 */
export function routesOf(meta: SendMeta | undefined): { v1: boolean; v2: V2Route | null } {
  const serving = meta && typeof meta.serving === "object" && meta.serving !== null ? (meta.serving as Record<string, unknown>) : {};
  const apiVersion = serving.apiVersion;
  if (apiVersion !== "2" && apiVersion !== "2_dual") return { v1: true, v2: null };
  const draw: StudioDraw = {
    splitId: typeof serving.splitId === "string" ? serving.splitId : null,
    splitRevision: typeof serving.splitRevision === "number" ? serving.splitRevision : null,
    assignment: serving.assignment === "split" || serving.assignment === "single" || serving.assignment === "no_id" ? serving.assignment : null,
    ...(typeof serving.campaignId === "string" ? { campaignId: serving.campaignId } : {}),
    ...(typeof serving.campaignId === "string" && typeof serving.campaignRevision === "number" ? { campaignRevision: serving.campaignRevision } : {}),
  };
  return { v1: apiVersion === "2_dual", v2: { apiVersion, draw } };
}

/**
 * One outcome for a send that went to one endpoint or two. Transient if either
 * is (the tracker resends both, which each endpoint takes as a repeat), else
 * rejected if either is (the reason says which), else accepted.
 */
export function combineRouteResults(v1: SinkResult | null, v2: SinkResult | null): SinkResult {
  const sent = [v1 && { name: "/onboarding-response", r: v1 }, v2 && { name: "/v2/onboarding", r: v2 }].filter(
    (x): x is { name: string; r: SinkResult } => !!x,
  );
  if (sent.length === 1) return sent[0].r;
  const transient = sent.find((x) => x.r.outcome === "transient");
  if (transient) return { outcome: "transient", reason: `${transient.name}: ${transient.r.reason ?? "no answer"}` };
  const rejected = sent.find((x) => x.r.outcome === "rejected");
  if (rejected) return { outcome: "rejected", reason: `${rejected.name}${rejected.r.reason ? `: ${rejected.r.reason}` : ""}` };
  return { outcome: "accepted" };
}
