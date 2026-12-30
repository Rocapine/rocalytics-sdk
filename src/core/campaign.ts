// The Onboarding Studio campaign a paywall or an onboarding was served from, as
// the Studio's /v2 answer carries it. Checked apart from the split: a project
// can have one without the other, and a bad one costs neither the snapshot nor
// the split.
import { hasBadText, utf8ByteLength } from "./text";

export interface CampaignInfo {
  campaignId: string;
  campaignRevision?: number;
}

/** The ingest stores the revision as a 32-bit integer. */
const MAX_REVISION = 2_147_483_647;

/** Both fields, checked. Null and undefined both mean absent; `problem` says why a set one was dropped. */
export function readCampaign(input: { campaignId?: unknown; campaignRevision?: unknown }): { campaign?: CampaignInfo; problem?: string } {
  const campaignId = input.campaignId ?? undefined;
  const campaignRevision = input.campaignRevision ?? undefined;
  if (campaignId === undefined) {
    return campaignRevision === undefined ? {} : { problem: "campaignRevision requires campaignId" };
  }
  if (!(typeof campaignId === "string" && campaignId.length >= 1 && utf8ByteLength(campaignId) <= 128 && !hasBadText(campaignId))) {
    return { problem: "campaignId must be 1 to 128 UTF-8 bytes, with no NUL or lone surrogate" };
  }
  if (campaignRevision === undefined) return { campaign: { campaignId } };
  if (!(Number.isInteger(campaignRevision) && (campaignRevision as number) >= 1 && (campaignRevision as number) <= MAX_REVISION)) {
    return { problem: `campaignRevision must be an integer from 1 to ${MAX_REVISION}` };
  }
  return { campaign: { campaignId, campaignRevision: campaignRevision as number } };
}
