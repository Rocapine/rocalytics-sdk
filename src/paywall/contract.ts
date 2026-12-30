// Paywall presentation contract v1.3 (schema_version 1): the payload types.
// Normative text: docs/paywall-presentation-contract.md. src/paywall/contract.ts
// is this file, byte for byte, except its import line (test/paywall-docs.test.ts).
import type { RunContext, Timestamp } from "../onboarding/contract";

export type PresentationStatus = "in_progress" | "ended";
export type PresentationOutcomeStatus = "purchased" | "dismissed" | "cancelled" | "error";
export type PresentationSurface = "present" | "paywall_step" | "placement";
/** Who served the paywall. Absent means "studio". */
export type PresentationProvider = "studio" | "external" | "native";

/** v1.2. How the Studio picked the paywall it served. Only "split" is an exposure to a split. */
export type PresentationAssignment = "split" | "single" | "no_id";

export interface PresentationPaywall {
  /** The moment's key: what the host passed to `present()`. Required when the provider is "studio". */
  moment_key?: string;
  /** The Studio paywall id the moment's audience waterfall picked. Required when the provider is "studio". */
  paywall_id?: string;
  /** The audience that matched; null when the catalog carried none, and for a paywall the Studio did not serve. */
  audience_id: string | null;
  /** "external": rendered by a third-party paywall service. */
  render_mode: "elements" | "custom" | "external";
  billing: "store" | "stripe";
  variant_key?: string;
  deployment_id?: string;
  /** The app's trigger name. Required when the provider is "external". */
  placement?: string;
  /** The non-Studio paywall's id. Required when the provider is "external" or "native". */
  external_paywall_id?: string;
  /** Free text naming the paywall service. */
  provider_name?: string;
  /** v1.2. The Studio split the paywall was served from. Goes with split_revision; required when assignment is "split". */
  split_id?: string;
  /** v1.2. The split's revision at the time: which shares were in force. */
  split_revision?: number;
  /** v1.2. Only for a paywall the Studio served. Absent when its answer carried none. */
  assignment?: PresentationAssignment;
  /** v1.3. The Studio campaign the paywall was served from. Only for a paywall the Studio served. */
  campaign_id?: string;
  /** v1.3. The campaign's revision at the time. Only with campaign_id. */
  campaign_revision?: number;
}

export interface PresentationTransaction {
  /**
   * The exact value the app passes to Rocalytics' `purchase` call (`originalTransactionIdentifier`).
   * iOS: StoreKit's original transaction id, the join key to the store-notification rows.
   * Android: the Play order id (GPA.…); not used to join.
   */
  original_transaction_identifier?: string;
  /** Android only: the Play purchase token, the proceeds join key on Android. */
  purchase_token?: string;
  product_id?: string;
  /** True when the purchase only restored existing access (a restore, a web redemption). Not a conversion. */
  restored?: boolean;
}

export interface PresentationOutcome {
  status: PresentationOutcomeStatus;
  /** Only with status "error": the SDK's reason, e.g. "render-error". */
  reason?: string;
  /** Only with status "purchased". Absent when the host reported none. */
  transaction?: PresentationTransaction;
}

interface PresentationBase {
  schema_version: 1;
  /** Client-minted, lowercase UUID. One per presentation. */
  presentation_id: string;
  /** Starts at 1 and increases with every send of this presentation. */
  seq: number;
  started_at: Timestamp;
  shown_at: Timestamp | null;
  sent_at: Timestamp;
  paywall: PresentationPaywall;
  surface: PresentationSurface;
  /** v1.1. Absent means "studio": a v1 snapshot has no provider. */
  provider?: PresentationProvider;
  /** Only for surface "paywall_step": the onboarding run it sits in. */
  onboarding_run?: { run_id: string; step_key: string };
  context: RunContext;
}

export interface InProgressPresentationSnapshot extends PresentationBase {
  status: "in_progress";
  ended_at: null;
  outcome: null;
}

export interface EndedPresentationSnapshot extends PresentationBase {
  status: "ended";
  ended_at: Timestamp;
  outcome: PresentationOutcome;
}

export type PaywallPresentationSnapshot = InProgressPresentationSnapshot | EndedPresentationSnapshot;
