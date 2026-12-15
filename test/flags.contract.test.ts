import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { unsupportedKeywords, validate } from "./miniJsonSchema";
import { bucketOf, evaluate, murmur3, type FlagAttributes, type RulesFile } from "../src/flags";

// docs/flags-rules.schema.json is the contract between Lens (writer), the edge worker and the SDK.
// test/vectors/flags-vectors.json pins its meaning: Lens's compiler tests and the edge tests keep a
// copy pinned by SHA-256, so editing either file shows up there as a failing test.

const ROOT = path.join(__dirname, "..");
const schema = JSON.parse(fs.readFileSync(path.join(ROOT, "docs/flags-rules.schema.json"), "utf8"));
type Vectors = {
  murmur3: { input: string; seed: number; output: number }[];
  buckets: { salt: string; unit: string; bucket: number }[];
  files: Record<string, RulesFile>;
  cases: { name: string; rules: string | null; flag: string; unit: string; attributes: Record<string, unknown>; expect: { variant: string | null; reason: string; audience: string | null; flag_revision: number | null } }[];
};
const vectors: Vectors = JSON.parse(fs.readFileSync(path.join(ROOT, "test/vectors/flags-vectors.json"), "utf8"));

describe("the rules file schema", () => {
  it("uses only keywords the test validator enforces", () => {
    expect(unsupportedKeywords(schema)).toEqual([]);
  });

  it("every vector file conforms", () => {
    const names = Object.keys(vectors.files);
    expect(names.length).toBeGreaterThan(20);
    for (const name of names) expect(validate(schema, vectors.files[name]), name).toEqual([]);
  });

  it("every vector file's splits sum to 10000, name known variants, and end with control", () => {
    for (const [name, file] of Object.entries(vectors.files)) {
      for (const [key, flag] of Object.entries(file.flags)) {
        expect(Object.keys(flag.variants), `${name}.${key}`).toContain(flag.control);
        expect(flag.audiences.at(-1)!.filters, `${name}.${key}: last audience`).toEqual([]);
        for (const a of flag.audiences) {
          expect(a.split.reduce((n, [, bp]) => n + bp, 0), `${name}.${key}.${a.id}`).toBe(10000);
          expect(a.split.at(-1)![0], `${name}.${key}.${a.id}`).toBe(flag.control);
          for (const [v] of a.split) expect(Object.keys(flag.variants)).toContain(v);
        }
      }
    }
  });

  it("refuses what Lens must never write", () => {
    const base = vectors.files.rollout_20;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any -- mutating arbitrary JSON
    type Json = any;
    const bad = (mutate: (f: Json) => void) => {
      const f: Json = JSON.parse(JSON.stringify(base));
      mutate(f);
      return validate(schema, f);
    };
    expect(bad((f) => (f.schema = 2))).not.toEqual([]);
    expect(bad((f) => (f.revision = 0))).not.toEqual([]);
    expect(bad((f) => (f.flags["Bad-Key"] = f.flags.signup_cta))).not.toEqual([]);
    expect(bad((f) => (f.flags.signup_cta.state = "draft"))).not.toEqual([]);
    expect(bad((f) => (f.flags.signup_cta.audiences = []))).not.toEqual([]);
    expect(bad((f) => (f.flags.signup_cta.audiences[0].filters = [{ attr: "country", op: "is", value: "FR" }]))).not.toEqual([]);
    expect(bad((f) => (f.flags.signup_cta.audiences[0].filters = [{ attr: "country", op: "in", values: ["fr"] }]))).not.toEqual([]);
    expect(bad((f) => (f.flags.signup_cta.audiences[0].filters = [{ attr: "app_version", op: "gte", value: "1.x" }]))).not.toEqual([]);
    expect(bad((f) => (f.flags.signup_cta.audiences[0].filters = [{ attr: "plan", op: "is", value: "free" }]))).not.toEqual([]);
    expect(bad((f) => (f.flags.signup_cta.audiences[0].split = [["b", 20001]]))).not.toEqual([]);
  });
});

describe("the shared vectors", () => {
  it("murmur3_32 gives the reference outputs", () => {
    expect(vectors.murmur3.length).toBeGreaterThanOrEqual(10);
    for (const v of vectors.murmur3) expect(murmur3(v.input, v.seed), JSON.stringify(v.input)).toBe(v.output);
  });

  it("buckets are murmur3 of '<salt>/<unit>' mod 10000, edges 0 and 9999 included", () => {
    for (const b of vectors.buckets) expect(bucketOf(b.salt, b.unit)).toBe(b.bucket);
    expect(vectors.buckets.map((b) => b.bucket)).toEqual(expect.arrayContaining([0, 9999]));
  });

  it("covers every reason and every filter attribute", () => {
    expect(new Set(vectors.cases.map((c) => c.expect.reason))).toEqual(new Set(["matched", "flag_off", "no_rules", "unknown_flag"]));
    const attrs = new Set(Object.values(vectors.files).flatMap((f) => Object.values(f.flags).flatMap((fl) => fl.audiences.flatMap((a) => a.filters.map((x) => x.attr.replace(/^custom\..*/, "custom"))))));
    expect(attrs).toEqual(new Set(["platform", "app_version", "os_version", "country", "language", "days_since_install", "signed_in", "custom"]));
  });

  for (const c of vectors.cases) {
    it(c.name, () => {
      const rules = c.rules === null ? null : vectors.files[c.rules];
      const ev = evaluate(rules, c.flag, c.unit, c.attributes as FlagAttributes);
      expect({ variant: ev.variant, reason: ev.reason, audience: ev.audience, flag_revision: ev.flagRevision }).toEqual(c.expect);
      if (ev.variant !== null) expect(ev.value).toEqual(rules!.flags[c.flag].variants[ev.variant]);
    });
  }
});

describe("bucketing", () => {
  it("raising a share only moves users out of control", () => {
    const at = (bp: number) => ({ ...vectors.files.rollout_20, flags: { signup_cta: { ...vectors.files.rollout_20.flags.signup_cta, audiences: [{ id: "everyone", filters: [], split: [["b", bp], ["control", 10000 - bp]] as [string, number][] }] } } });
    const before = at(2000);
    const after = at(3000);
    let moved = 0;
    for (let i = 0; i < 5000; i++) {
      const unit = `unit-${i}`;
      const a = evaluate(before, "signup_cta", unit, {}).variant;
      const b = evaluate(after, "signup_cta", unit, {}).variant;
      if (a === "b") expect(b).toBe("b");
      if (a !== b) moved++;
    }
    expect(moved).toBeGreaterThan(300);
    expect(moved).toBeLessThan(700);
  });

  it("is spread evenly", () => {
    const counts = new Array(10).fill(0);
    for (let i = 0; i < 20000; i++) counts[Math.floor(bucketOf("salt", `u${i}`) / 1000)]++;
    for (const n of counts) expect(Math.abs(n - 2000)).toBeLessThan(200);
  });

  it("hashes non-ASCII units as UTF-8", () => {
    expect(murmur3("été/日本")).toBe(vectors.murmur3.find((v) => v.input === "été/日本")!.output);
    expect(murmur3("😀")).toBe(murmur3("\u{1F600}"));
  });
});

describe("evaluate never throws", () => {
  it("reads a malformed flag as not in the file", () => {
    const broken = { schema: 1, app_id: "x", revision: 1, published_at: "", flags: { f: { state: "on", audiences: null } } } as unknown as RulesFile;
    expect(evaluate(broken, "f", "u", {}).reason).toBe("unknown_flag");
    expect(evaluate(broken, "__proto__", "u", {}).reason).toBe("unknown_flag");
  });
});
