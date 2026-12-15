// @rocapine/rocalytics-sdk/flags: feature flags written in Lens, evaluated on the device.
// Contract: docs/flags-rules.schema.json; shared vectors: test/vectors/flags-vectors.json.

export { RocalyticsFlags, ROCALYTICS_FLAGS_BASE } from "./flags";
export type { AppStateLike, FlagsAnalytics, FlagsHost, RocalyticsFlagsOptions } from "./flags";
export { createUseFlag } from "./react";
export type { ReactLike } from "./react";
export { evaluate, matchesFilter } from "./evaluate";
export { bucketOf, murmur3 } from "./murmur3";
export { compareVersions, parseVersion } from "./version";
export { DEFAULT_VARIANT, MAX_RULES_BYTES } from "./contract";
export type {
  FlagAttributes,
  FlagAudience,
  FlagDeviceContext,
  FlagEvaluation,
  FlagFilter,
  FlagReason,
  FlagRules,
  FlagState,
  RulesFile,
} from "./contract";
export type { FlagsFetch } from "./store";
