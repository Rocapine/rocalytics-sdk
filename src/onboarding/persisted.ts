// What the tracker keeps in storage, and the check every stored value goes
// through before use. Storage outlives app versions and can be corrupted, so
// nothing read from it is trusted: an invalid part is dropped and reported,
// and the stored value is then rewritten without it.
import type { Outbound } from "../core/delivery";
import { hasBadText, wellFormedText } from "../core/text";
import type { OnboardingRunSnapshot } from "./contract";
import { readCampaign } from "../core/campaign";
import { readSplit } from "../core/split";
import { isApiVersion } from "./input";
import type { RunState } from "./state";

export interface Persisted {
  format: 1;
  /** The destination of the sink of the tracker that wrote it; absent when that sink had none. */
  destination?: string;
  current: RunState | null;
  outboxes: Record<string, Outbound<OnboardingRunSnapshot>>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const TIMESTAMP = /^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}\.[0-9]{3}Z$/;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const isTimestamp = (v: unknown) => typeof v === "string" && TIMESTAMP.test(v);
const isSeq = (v: unknown) => typeof v === "number" && Number.isInteger(v) && v >= 1;

const isEntry = (e: unknown) =>
  isObj(e) &&
  typeof e.step_key === "string" &&
  isTimestamp(e.entered_at) &&
  (e.exited_at === null || isTimestamp(e.exited_at)) &&
  Array.isArray(e.answers) &&
  e.answers.every(isObj);

export function isRunState(v: unknown): v is RunState {
  if (!isObj(v)) return false;
  const { onboarding, context, manifest } = v;
  return (
    typeof v.runId === "string" && UUID.test(v.runId) &&
    typeof v.lastSeq === "number" && Number.isInteger(v.lastSeq) && v.lastSeq >= 0 &&
    isObj(onboarding) && typeof onboarding.key === "string" && typeof onboarding.version === "string" &&
    isObj(context) &&
    isObj(manifest) && Array.isArray(manifest.steps) && manifest.steps.length > 0 &&
    manifest.steps.every((s) => isObj(s) && typeof s.step_key === "string") &&
    Array.isArray(v.steps) && v.steps.every(isEntry) &&
    (v.studio === undefined || isObj(v.studio)) &&
    (v.properties === undefined || isObj(v.properties)) &&
    typeof v.provisionalExit === "boolean" &&
    typeof v.truncated === "boolean" &&
    (v.status === "in_progress" || v.status === "completed") &&
    (v.completedAt === null || isTimestamp(v.completedAt)) &&
    typeof v.lastActiveAt === "number" && Number.isFinite(v.lastActiveAt) &&
    (v.dirty === undefined || typeof v.dirty === "boolean")
  );
}

/** Whether a stored `serving` (how the Studio served a run) is well formed. */
function servingOk(serving: unknown): boolean {
  if (!isObj(serving)) return false;
  const { split, problem } = readSplit(serving);
  const { campaign, problem: campaignProblem } = readCampaign(serving);
  const versionOk = serving.apiVersion === undefined || isApiVersion(serving.apiVersion);
  return !problem && !campaignProblem && versionOk && (!!split || !!campaign || serving.apiVersion !== undefined);
}

/** `run` with its `serving` checked: a malformed one is dropped, and the run kept. */
function checkServing(run: RunState, problems: string[]): RunState {
  if (run.serving === undefined || servingOk(run.serving)) return run;
  const { serving: _dropped, ...rest } = run;
  problems.push("how the stored run was served is malformed");
  return rest;
}

/**
 * `item` with its `meta` checked: only `{ serving }`, well formed, is kept. A
 * malformed one is dropped and the snapshot kept, so it goes to the v1
 * endpoint, which every Studio version accepts.
 */
function checkMeta(runId: string, item: Outbound<OnboardingRunSnapshot>, problems: string[]): Outbound<OnboardingRunSnapshot> {
  if (item.meta === undefined) return item;
  const { meta, ...rest } = item;
  if (isObj(meta) && Object.keys(meta).length === 1 && servingOk(meta.serving)) return item;
  problems.push(`how the stored snapshot of run "${runId}" was served is malformed`);
  return rest;
}

/** An unsent snapshot of run `runId`: a positive seq and a body that is that run's snapshot at that seq. */
export function isOutbound(runId: string, v: unknown): v is Outbound<OnboardingRunSnapshot> {
  if (!isObj(v) || !isSeq(v.seq) || !isObj(v.body)) return false;
  const b = v.body;
  return (
    b.run_id === runId &&
    b.seq === v.seq &&
    (b.status === "in_progress" || b.status === "completed") &&
    Array.isArray(b.steps) && b.steps.length > 0 &&
    isObj(b.manifest) && isObj(b.onboarding) && isObj(b.context)
  );
}

const hasBadTextDeep = (v: unknown): boolean =>
  typeof v === "string" ? hasBadText(v) :
  Array.isArray(v) ? v.some(hasBadTextDeep) :
  isObj(v) ? Object.entries(v).some(([k, x]) => hasBadText(k) || hasBadTextDeep(x)) : false;

const wellFormedDeep = (v: unknown): unknown =>
  typeof v === "string" ? wellFormedText(v) :
  Array.isArray(v) ? v.map(wellFormedDeep) :
  isObj(v) ? Object.fromEntries(Object.entries(v).map(([k, x]) => [wellFormedText(k), wellFormedDeep(x)])) : v;

/**
 * `v` with every string and key made well formed. An earlier build could store
 * a NUL or a lone surrogate the ingest rejects for good; `repaired` says one was.
 */
function repairText<T>(v: T, repaired: string[], what: string): T {
  if (!hasBadTextDeep(v)) return v;
  repaired.push(what);
  return wellFormedDeep(v) as T;
}

/** The usable parts of a stored value, what was dropped, and what had its text repaired. */
export function parsePersisted(raw: unknown): {
  current: RunState | null;
  outboxes: [string, Outbound<OnboardingRunSnapshot>][];
  problems: string[];
  repaired: string[];
} {
  const problems: string[] = [];
  const repaired: string[] = [];
  if (!isObj(raw) || raw.format !== 1) {
    return { current: null, outboxes: [], problems: ["unrecognised stored state"], repaired };
  }
  let current: RunState | null = null;
  if (raw.current !== null && raw.current !== undefined) {
    if (isRunState(raw.current)) current = repairText(checkServing(raw.current, problems), repaired, "the stored run");
    else problems.push("the stored run is malformed");
  }
  const outboxes: [string, Outbound<OnboardingRunSnapshot>][] = [];
  if (isObj(raw.outboxes)) {
    for (const [runId, item] of Object.entries(raw.outboxes)) {
      if (isOutbound(runId, item)) outboxes.push([runId, repairText(checkMeta(runId, item, problems), repaired, `the stored snapshot of run "${runId}"`)]);
      else problems.push(`the stored snapshot of run "${runId}" is malformed`);
    }
  } else if (raw.outboxes !== undefined) {
    problems.push("the stored snapshots are malformed");
  }
  return { current, outboxes, problems, repaired };
}
