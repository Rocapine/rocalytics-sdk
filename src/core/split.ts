// The Onboarding Studio split a paywall or an onboarding was served from, as the
// Studio's /v2 answer carries it. Both trackers take the same three fields and
// check them here. A bad one never costs the snapshot: it drops the split only.
import { hasBadText, utf8ByteLength } from "./text";

/**
 * How the Studio picked what it served. `split`: drawn by a running split.
 * `single`: one candidate, nothing to draw. `no_id`: the request carried no id
 * to draw on, so the split's Control was served.
 */
export type StudioAssignment = "split" | "single" | "no_id";

export interface SplitInfo {
  splitId?: string;
  splitRevision?: number;
  assignment: StudioAssignment;
}

const ASSIGNMENTS = ["split", "single", "no_id"];
/** The ingest stores the revision as a 32-bit integer. */
const MAX_REVISION = 2_147_483_647;

/** The three fields, checked. Null and undefined both mean absent; `problem` says why a set one was dropped. */
export function readSplit(input: { splitId?: unknown; splitRevision?: unknown; assignment?: unknown }): { split?: SplitInfo; problem?: string } {
  const splitId = input.splitId ?? undefined;
  const splitRevision = input.splitRevision ?? undefined;
  const assignment = input.assignment ?? undefined;
  if (splitId === undefined && splitRevision === undefined && assignment === undefined) return {};
  if (!ASSIGNMENTS.includes(assignment as string)) return { problem: "assignment must be split, single or no_id" };
  if (splitId !== undefined && !(typeof splitId === "string" && splitId.length >= 1 && utf8ByteLength(splitId) <= 128 && !hasBadText(splitId))) {
    return { problem: "splitId must be 1 to 128 UTF-8 bytes, with no NUL or lone surrogate" };
  }
  if (splitRevision !== undefined && !(Number.isInteger(splitRevision) && (splitRevision as number) >= 1 && (splitRevision as number) <= MAX_REVISION)) {
    return { problem: `splitRevision must be an integer from 1 to ${MAX_REVISION}` };
  }
  if ((splitId === undefined) !== (splitRevision === undefined)) return { problem: "splitId and splitRevision go together" };
  if (assignment === "split" && splitId === undefined) return { problem: "assignment split requires splitId and splitRevision" };
  return {
    split: {
      ...(splitId !== undefined ? { splitId: splitId as string, splitRevision: splitRevision as number } : {}),
      assignment: assignment as StudioAssignment,
    },
  };
}
