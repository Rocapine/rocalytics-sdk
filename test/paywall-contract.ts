// Test-side view of the paywall presentation contract: the schema, the rules
// JSON Schema cannot express (section 4 of docs/paywall-presentation-contract.md)
// and the ingest's acceptance rules (section 5).
import fs from "node:fs";
import path from "node:path";
import { expect } from "vitest";
import { validate } from "./miniJsonSchema";

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any

export const DOCS = path.join(__dirname, "..", "docs");
export const presentationSchema = JSON.parse(fs.readFileSync(path.join(DOCS, "paywall-presentation.schema.json"), "utf8"));

/** 16 KiB: a presentation is small; anything bigger is a bug. */
export const PRESENTATION_SIZE_LIMIT = 16_384;
const sizeOf = (p: unknown) => Buffer.byteLength(JSON.stringify(p), "utf8");

export function presentationSemanticErrors(p: Json): string[] {
  const errors: string[] = [];
  const ended = p.status === "ended";
  if (ended !== (p.ended_at !== null)) errors.push("ended_at must be set exactly when status is ended");
  if (ended !== (p.outcome !== null)) errors.push("outcome must be set exactly when status is ended");
  if (p.shown_at !== null && p.shown_at < p.started_at) errors.push("shown_at before started_at");
  if (p.ended_at !== null && p.ended_at < (p.shown_at ?? p.started_at)) errors.push("ended_at before shown_at/started_at");
  if (p.sent_at < p.started_at) errors.push("sent_at before started_at");
  const o = p.outcome;
  if (o) {
    if (o.reason !== undefined && o.status !== "error") errors.push("reason only with status error");
    if (o.transaction !== undefined && o.status !== "purchased") errors.push("transaction only with status purchased");
    if (o.transaction !== undefined && Object.keys(o.transaction).length === 0) errors.push("transaction must not be empty");
    if (o.status === "purchased" && p.shown_at === null) errors.push("purchased requires shown_at");
  }
  if ((p.surface === "paywall_step") !== (p.onboarding_run !== undefined) && p.onboarding_run !== undefined) {
    errors.push("onboarding_run only with surface paywall_step");
  }
  // v1.1: the ids each provider requires. A missing provider is "studio".
  const provider = p.provider ?? "studio";
  const required = provider === "studio" ? ["moment_key", "paywall_id"]
    : provider === "external" ? ["placement", "external_paywall_id"]
    : ["external_paywall_id"];
  for (const k of required) if (p.paywall?.[k] === undefined) errors.push(`paywall.${k} required with provider ${provider}`);
  // v1.2: the split fields go together, and belong to a Studio-served paywall.
  const { split_id, split_revision, assignment } = p.paywall ?? {};
  const splitSet = [split_id, split_revision, assignment].some((v) => v !== undefined);
  if ((split_id === undefined) !== (split_revision === undefined)) errors.push("split_id and split_revision go together");
  if (split_id !== undefined && assignment === undefined) errors.push("split_id requires assignment");
  if (assignment === "split" && split_id === undefined) errors.push("assignment split requires split_id");
  if (splitSet && provider !== "studio") errors.push("split fields only with provider studio");
  // v1.3: a revision needs its campaign, and both belong to a Studio-served paywall.
  const { campaign_id, campaign_revision } = p.paywall ?? {};
  if (campaign_revision !== undefined && campaign_id === undefined) errors.push("campaign_revision requires campaign_id");
  if (campaign_id !== undefined && provider !== "studio") errors.push("campaign fields only with provider studio");
  return errors;
}

export function assertPresentationConformant(p: unknown): void {
  expect(sizeOf(p), "snapshot size").toBeLessThanOrEqual(PRESENTATION_SIZE_LIMIT);
  expect(validate(presentationSchema, p), `schema errors for ${JSON.stringify(p).slice(0, 200)}`).toEqual([]);
  expect(presentationSemanticErrors(p as Json), "section 4 rules").toEqual([]);
}

export type Outcome = "accepted" | "ignored" | "rejected";
const IMMUTABLE = ["presentation_id", "started_at", "paywall", "surface", "onboarding_run", "context"] as const;
/** A missing provider and "studio" are the same provider (v1.1). */
const providerOf = (p: Json) => p.provider ?? "studio";

const judge = (p: Json) => [...validate(presentationSchema, p), ...presentationSemanticErrors(p)].length;

const SPLIT_KEYS = ["split_id", "split_revision", "assignment"];
const CAMPAIGN_KEYS = ["campaign_id", "campaign_revision"];
function without(p: Json, keys: string[]): Json {
  const paywall = { ...p.paywall };
  for (const k of keys) delete paywall[k];
  return { ...p, paywall };
}
/** The snapshot without its labels, which are pinned from the first one and never compared. */
const withoutLabels = (p: Json) => without(p, [...SPLIT_KEYS, ...CAMPAIGN_KEYS]);

/** Section 5: a bad split (v1.2) or campaign (v1.3) is removed, each on its own, and never costs the snapshot. */
function withoutBadLabels(sent: Json): Json {
  let p = sent;
  for (const keys of [SPLIT_KEYS, CAMPAIGN_KEYS]) {
    if (!p.paywall || judge(p) === 0) return p;
    const stripped = without(p, keys);
    // Only when these fields are part of what is wrong.
    if (judge(stripped) < judge(p)) p = stripped;
  }
  return p;
}

/** Section 5: what the ingest answers, given the stored snapshot for this (roca_id, presentation_id). */
export function acceptPresentation(stored: Json | null, sent: Json): Outcome {
  const incoming = withoutBadLabels(sent);
  if (stored?.status === "ended") return "ignored";
  if (sizeOf(incoming) > PRESENTATION_SIZE_LIMIT) return "rejected";
  if (validate(presentationSchema, incoming).length > 0 || presentationSemanticErrors(incoming).length > 0) return "rejected";
  if (stored === null) return "accepted";
  const pinned = withoutLabels(stored);
  const next = withoutLabels(incoming);
  for (const f of IMMUTABLE) if (JSON.stringify(pinned[f]) !== JSON.stringify(next[f])) return "rejected";
  if (providerOf(stored) !== providerOf(incoming)) return "rejected";
  return incoming.seq > stored.seq ? "accepted" : "ignored";
}
