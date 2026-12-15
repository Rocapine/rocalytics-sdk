// Pure evaluation of one flag for one unit: the four steps of docs/flags-rules.schema.json.
// Shared vectors: test/vectors/flags-vectors.json.

import type { FlagAttributes, FlagEvaluation, FlagFilter, RulesFile } from "./contract";
import { bucketOf } from "./murmur3";
import { compareVersions, parseVersion } from "./version";

const isNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
/** Same value: numbers compare as numbers, everything else needs the same type (true is not 1). */
const same = (a: unknown, b: unknown) => a === b && typeof a === typeof b;

/** Whether `filter` matches. An attribute the device does not know, or of another type, does not match. */
export function matchesFilter(filter: FlagFilter, attrs: FlagAttributes): boolean {
  const f = filter as { attr: string; op: string; value?: unknown; values?: unknown[] };
  const v = (attrs as Record<string, unknown>)[f.attr];
  if (v === undefined || v === null) return false;
  if (f.attr === "app_version" || f.attr === "os_version") {
    const x = parseVersion(v);
    if (!x) return false;
    if (f.op === "between") {
      const lo = parseVersion(f.values?.[0]);
      const hi = parseVersion(f.values?.[1]);
      return !!lo && !!hi && compareVersions(x, lo) >= 0 && compareVersions(x, hi) <= 0;
    }
    const y = parseVersion(f.value);
    if (!y) return false;
    const c = compareVersions(x, y);
    return f.op === "eq" ? c === 0 : f.op === "gte" ? c >= 0 : f.op === "lt" ? c < 0 : false;
  }
  switch (f.op) {
    case "is":
      return same(v, f.value);
    case "in":
    case "not_in": {
      if ((f.attr === "country" || f.attr === "language") && typeof v !== "string") return false;
      const hit = Array.isArray(f.values) && f.values.some((t) => same(v, t));
      return f.op === "in" ? hit : !hit;
    }
    case "lt":
      return isNumber(v) && isNumber(f.value) && v < f.value;
    case "gte":
      return isNumber(v) && isNumber(f.value) && v >= f.value;
    default:
      return false;
  }
}

/** The flag `key` for `unit`. Never throws: a malformed file reads as the flag not being in it. */
export function evaluate(rules: RulesFile | null, key: string, unit: string, attrs: FlagAttributes): FlagEvaluation {
  const fallback = (reason: "no_rules" | "unknown_flag"): FlagEvaluation => ({ variant: null, value: undefined, reason, audience: null, flagRevision: null });
  if (!rules) return fallback("no_rules");
  try {
    const flag = Object.prototype.hasOwnProperty.call(rules.flags, key) ? rules.flags[key] : undefined;
    if (!flag || typeof flag !== "object") return fallback("unknown_flag");
    const served = (variant: string, reason: "matched" | "flag_off", audience: string | null): FlagEvaluation =>
      Object.prototype.hasOwnProperty.call(flag.variants, variant)
        ? { variant, value: flag.variants[variant], reason, audience, flagRevision: flag.flag_revision }
        : fallback("unknown_flag");
    if (flag.state === "off") return served(flag.control, "flag_off", null);
    if (flag.state !== "on") return fallback("unknown_flag");
    for (const audience of flag.audiences) {
      if (!audience.filters.every((f) => matchesFilter(f, attrs))) continue;
      const bucket = bucketOf(flag.salt, unit);
      let total = 0;
      for (const [variant, bp] of audience.split) {
        total += bp;
        if (total > bucket) return served(variant, "matched", audience.id);
      }
      return served(flag.control, "matched", audience.id);
    }
    return served(flag.control, "matched", null);
  } catch {
    return fallback("unknown_flag");
  }
}
