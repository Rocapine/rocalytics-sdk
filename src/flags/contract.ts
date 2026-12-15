// The feature flag rules file and the values flags hand to the app.
// Normative schema: docs/flags-rules.schema.json. Written by Lens (Rocapine/rocalytics-lens) to KV,
// served by the edge worker (Rocapine/rocalytics-api edge/) at GET <baseUrl>/v1/flags/<app_id>.

export type FlagState = "on" | "off";

export type FlagFilter =
  | { attr: "platform"; op: "is"; value: "ios" | "android" }
  | { attr: "app_version"; op: "eq" | "gte" | "lt"; value: string }
  | { attr: "app_version"; op: "between"; values: [string, string] }
  | { attr: "os_version"; op: "gte" | "lt"; value: string }
  | { attr: "country" | "language"; op: "in" | "not_in"; values: string[] }
  | { attr: "days_since_install"; op: "lt" | "gte"; value: number }
  | { attr: "signed_in"; op: "is"; value: boolean }
  | { attr: `custom.${string}`; op: "is"; value: string | number | boolean }
  | { attr: `custom.${string}`; op: "in"; values: (string | number | boolean)[] }
  | { attr: `custom.${string}`; op: "lt" | "gte"; value: number };

export interface FlagAudience {
  id: string;
  /** All must match. Empty: everyone. */
  filters: FlagFilter[];
  /** [variant key, basis points], summing to 10000, control last. */
  split: [string, number][];
}

export interface FlagRules {
  state: FlagState;
  flag_revision: number;
  salt: string;
  control: string;
  variants: Record<string, unknown>;
  audiences: FlagAudience[];
}

export interface RulesFile {
  schema: 1;
  app_id: string;
  revision: number;
  published_at: string;
  flags: Record<string, FlagRules>;
}

/** What a filter can read. A missing key is unknown to the device: a filter on it does not match. */
export interface FlagAttributes {
  platform?: string | null;
  app_version?: string | null;
  os_version?: string | null;
  country?: string | null;
  language?: string | null;
  days_since_install?: number | null;
  signed_in?: boolean | null;
  [custom: `custom.${string}`]: string | number | boolean | null | undefined;
}

/**
 * Why a flag has its value: an audience gave this variant (`matched`), the flag is Off and serves
 * control (`flag_off`), no rules file yet (`no_rules`), or the flag is not in the file
 * (`unknown_flag`); the last two hand back the code default.
 */
export type FlagReason = "matched" | "flag_off" | "no_rules" | "unknown_flag";

export interface FlagEvaluation {
  /** The variant served; null for the code default. */
  variant: string | null;
  /** The variant's value; undefined for the code default. */
  value: unknown;
  reason: FlagReason;
  /** The audience that matched; null unless `matched`. */
  audience: string | null;
  flagRevision: number | null;
}

/** Device facts flags filter on, supplied by the Rocalytics client (`client.flagContext()`). */
export interface FlagDeviceContext {
  appId: string | null;
  platform: string;
  appVersion: string | null;
  osVersion: string | null;
  /** BCP 47, e.g. `fr-FR`. */
  locale: string | null;
  /** When the app was installed on this device, ms since the epoch. */
  installTime: number | null;
}

/** The largest rules file the SDK accepts, in bytes of JSON. */
export const MAX_RULES_BYTES = 256 * 1024;

/** The `variant` of an `$exposure` that handed back the code default (`no_rules`, `unknown_flag`). */
export const DEFAULT_VARIANT = "$default";
