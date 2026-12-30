import type { PaywallPresentationSnapshot } from "./paywall-presentation.types";

const context = {
  app_version: "2.4.0", build: "412", platform: "android", os_version: "15",
  locale: "en-US", timezone: "America/New_York", library_version: "0.1.0",
} as const;
const paywall = {
  moment_key: "settings_upgrade", paywall_id: "4b1f0e7c-2d1a-4c55-9a0e-6f2d3c1b7a90",
  audience_id: "a9e1c3d2-7b6f-4e21-8c0d-5f4a3b2c1d0e", render_mode: "custom", billing: "store",
} as const;
const id = "0192f1a2-7c3d-7e4f-8a5b-6c7d8e9f0a1b";

/** The three sends of one purchased presentation on Android. */
export const PURCHASED_ANDROID: PaywallPresentationSnapshot[] = [
  { schema_version: 1, presentation_id: id, seq: 1, status: "in_progress", started_at: "2026-01-10T09:00:00.000Z",
    shown_at: null, ended_at: null, sent_at: "2026-01-10T09:00:00.000Z", paywall, surface: "present", outcome: null, context },
  { schema_version: 1, presentation_id: id, seq: 2, status: "in_progress", started_at: "2026-01-10T09:00:00.000Z",
    shown_at: "2026-01-10T09:00:00.350Z", ended_at: null, sent_at: "2026-01-10T09:00:00.350Z", paywall, surface: "present", outcome: null, context },
  { schema_version: 1, presentation_id: id, seq: 3, status: "ended", started_at: "2026-01-10T09:00:00.000Z",
    shown_at: "2026-01-10T09:00:00.350Z", ended_at: "2026-01-10T09:00:41.120Z", sent_at: "2026-01-10T09:00:41.120Z",
    paywall, surface: "present", context,
    outcome: { status: "purchased", transaction: {
      original_transaction_identifier: "GPA.3311-4849-7511-34728",
      purchase_token: "mboecpopplapdphlhgegnpol.AO-J1OxExampleToken", product_id: "pro_annual" } } },
];

export const DISMISSED_STEP: PaywallPresentationSnapshot = {
  schema_version: 1, presentation_id: "0192f1a2-7c3d-7e4f-8a5b-6c7d8e9f0a1c", seq: 3, status: "ended",
  started_at: "2026-01-10T09:00:00.000Z", shown_at: "2026-01-10T09:00:00.200Z", ended_at: "2026-01-10T09:00:05.000Z",
  sent_at: "2026-01-10T09:00:05.000Z", paywall: { ...paywall, moment_key: "onboarding_end" }, surface: "paywall_step",
  onboarding_run: { run_id: "0192f1a2-0000-7000-8000-000000000001", step_key: "paywall" },
  outcome: { status: "dismissed" }, context: { ...context, platform: "ios", os_version: "18.1" },
};

export const RENDER_ERROR: PaywallPresentationSnapshot = {
  schema_version: 1, presentation_id: "0192f1a2-7c3d-7e4f-8a5b-6c7d8e9f0a1d", seq: 2, status: "ended",
  started_at: "2026-01-10T09:00:00.000Z", shown_at: null, ended_at: "2026-01-10T09:00:00.010Z",
  sent_at: "2026-01-10T09:00:00.010Z", paywall, surface: "present",
  outcome: { status: "error", reason: "unknown-custom-screen" }, context,
};

/** v1.1: a paywall served by a third-party paywall service at an in-app placement, purchased on iOS. */
export const EXTERNAL_PLACEMENT: PaywallPresentationSnapshot = {
  schema_version: 1, presentation_id: "0192f1a2-7c3d-7e4f-8a5b-6c7d8e9f0a1e", seq: 3, status: "ended",
  started_at: "2026-01-10T09:00:00.000Z", shown_at: "2026-01-10T09:00:00.400Z", ended_at: "2026-01-10T09:00:20.000Z",
  sent_at: "2026-01-10T09:00:20.000Z",
  paywall: {
    audience_id: null, render_mode: "external", billing: "store", variant_key: "variant-3",
    placement: "settings_upgrade", external_paywall_id: "annual_offer_v2", provider_name: "example-service",
  },
  surface: "placement", provider: "external",
  outcome: { status: "purchased", transaction: { original_transaction_identifier: "2000000123456789", product_id: "pro_annual" } },
  context: { ...context, platform: "ios", os_version: "18.1" },
};

/** v1.1: a paywall the app renders with its own code, as an onboarding step, dismissed. */
export const NATIVE_STEP: PaywallPresentationSnapshot = {
  schema_version: 1, presentation_id: "0192f1a2-7c3d-7e4f-8a5b-6c7d8e9f0a1f", seq: 3, status: "ended",
  started_at: "2026-01-10T09:00:00.000Z", shown_at: "2026-01-10T09:00:00.100Z", ended_at: "2026-01-10T09:00:09.000Z",
  sent_at: "2026-01-10T09:00:09.000Z",
  paywall: { audience_id: null, render_mode: "custom", billing: "store", external_paywall_id: "trial_toggle" },
  surface: "paywall_step", provider: "native",
  onboarding_run: { run_id: "0192f1a2-0000-7000-8000-000000000002", step_key: "paywall" },
  outcome: { status: "dismissed" }, context,
};

/** v1.2: drawn by a Studio split and seen, so an exposure to it. */
export const SPLIT_SHOWN: PaywallPresentationSnapshot = {
  schema_version: 1, presentation_id: "0192f1a2-7c3d-7e4f-8a5b-6c7d8e9f0a20", seq: 2, status: "in_progress",
  started_at: "2026-01-10T09:00:00.000Z", shown_at: "2026-01-10T09:00:00.350Z", ended_at: null, sent_at: "2026-01-10T09:00:00.350Z",
  paywall: {
    ...paywall, variant_key: "short-copy",
    split_id: "7d0c3b52-90a4-4f0e-b1c8-2f5a6d7e8b90", split_revision: 2, assignment: "split",
  },
  surface: "present", outcome: null, context,
};

/** v1.2: one candidate, so nothing was drawn. Not an exposure. */
export const SINGLE_SHOWN: PaywallPresentationSnapshot = {
  ...SPLIT_SHOWN, presentation_id: "0192f1a2-7c3d-7e4f-8a5b-6c7d8e9f0a21", paywall: { ...paywall, assignment: "single" },
} as PaywallPresentationSnapshot;

/** v1.3: served from a Studio campaign, and drawn by its split. */
export const CAMPAIGN_SHOWN: PaywallPresentationSnapshot = {
  ...SPLIT_SHOWN, presentation_id: "0192f1a2-7c3d-7e4f-8a5b-6c7d8e9f0a22",
  paywall: { ...SPLIT_SHOWN.paywall, campaign_id: "c1a5e0b4-6d2f-4a37-9e18-3b7c5d9f2a60", campaign_revision: 4 },
} as PaywallPresentationSnapshot;

export const ALL_EXAMPLES: PaywallPresentationSnapshot[] = [...PURCHASED_ANDROID, DISMISSED_STEP, RENDER_ERROR, EXTERNAL_PLACEMENT, NATIVE_STEP, SPLIT_SHOWN, SINGLE_SHOWN, CAMPAIGN_SHOWN];
