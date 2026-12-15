import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

// docs/site holds the SDK's user guide. It ships in the npm package, and Lens
// (lens.rocapine.io) reads it from the latest tarball when it builds its docs.
// These tests hold the contract Lens builds against (front matter, slugs,
// links) and keep the pages in step with the code they describe.

const ROOT = path.join(__dirname, "..");
const SITE = path.join(ROOT, "docs", "site");
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const PAGES = ["install", "identify-users", "track-events", "purchases", "onboarding-and-paywalls", "feature-flags", "event-reference"];

interface FrontMatter {
  title?: unknown;
  section?: unknown;
  order?: unknown;
  related?: unknown;
  summary?: unknown;
}

interface Page {
  slug: string;
  meta: FrontMatter;
  body: string;
}

/** The YAML subset the pages use: `key: scalar`, `key: [a, b]`. */
function parseFrontMatter(text: string): { meta: FrontMatter; body: string } {
  const match = /^---\n([\s\S]*?)\n---\n/.exec(text);
  if (!match) throw new Error("no front matter");
  const meta: Record<string, unknown> = {};
  for (const line of match[1].split("\n")) {
    const kv = /^([a-z_]+): (.+)$/.exec(line);
    if (!kv) throw new Error(`unreadable front matter line: ${line}`);
    const [, key, raw] = kv;
    if (key in meta) throw new Error(`duplicate key ${key}`);
    // Lens parses this with a real YAML parser: in a plain scalar, ": " starts a nested mapping
    // and " #" a comment (a summary with "Lens: turn…" broke the Lens build after 0.14.0).
    if (!raw.startsWith("[") && /: | #/.test(raw)) throw new Error(`plain scalar with ": " or " #" in ${key}: ${raw}`);
    meta[key] = raw.startsWith("[")
      ? raw.replace(/^\[|\]$/g, "").split(",").map((s) => s.trim()).filter(Boolean)
      : /^-?\d+$/.test(raw)
        ? Number(raw)
        : raw;
  }
  return { meta, body: text.slice(match[0].length) };
}

const pages: Page[] = fs
  .readdirSync(SITE)
  .filter((f) => f.endsWith(".md"))
  .map((f) => ({ slug: f.replace(/\.md$/, ""), ...parseFrontMatter(fs.readFileSync(path.join(SITE, f), "utf8")) }));
const bySlug = new Map(pages.map((p) => [p.slug, p]));

/** GitHub's heading anchors: lowercase, punctuation dropped, spaces to dashes. */
const anchor = (heading: string) =>
  heading
    .toLowerCase()
    .replace(/`/g, "")
    .replace(/[^a-z0-9 _-]/g, "")
    .replace(/ /g, "-");

const anchors = (body: string) => new Set(withoutCode(body).match(/^#{1,6} .+$/gm)?.map((h) => anchor(h.replace(/^#+ /, ""))) ?? []);

/** The body without fenced code blocks, where `#` and `[x](y)` mean something else. */
const withoutCode = (body: string) => body.replace(/^```[\s\S]*?^```$/gm, "");

describe("docs/site: the pages Lens reads", () => {
  it("holds exactly the SDK's pages", () => {
    expect(pages.map((p) => p.slug).sort()).toEqual([...PAGES].sort());
    expect(fs.readdirSync(SITE).filter((f) => !f.endsWith(".md"))).toEqual([]);
  });

  it("orders them as the sidebar shows them, with unique integer orders", () => {
    const ordered = [...pages].sort((a, b) => Number(a.meta.order) - Number(b.meta.order)).map((p) => p.slug);
    expect(ordered).toEqual(PAGES);
    for (const p of pages) expect(Number.isInteger(p.meta.order)).toBe(true);
    expect(new Set(pages.map((p) => p.meta.order)).size).toBe(pages.length);
  });

  for (const slug of PAGES) {
    describe(slug, () => {
      const page = () => bySlug.get(slug)!;

      it("has a slug Lens can route", () => {
        expect(slug).toMatch(/^[a-z0-9-]+$/);
      });

      it("has front matter: title, section sdk, related pages, a summary", () => {
        const { meta } = page();
        expect(Object.keys(meta).sort()).toEqual(["order", "related", "section", "summary", "title"]);
        expect(meta.section).toBe("sdk");
        expect(typeof meta.title).toBe("string");
        expect(typeof meta.summary).toBe("string");
        expect(String(meta.summary).length).toBeGreaterThan(20);
        expect(Array.isArray(meta.related)).toBe(true);
        for (const r of meta.related as string[]) {
          expect(bySlug.has(r), `related page ${r}`).toBe(true);
          expect(r).not.toBe(slug);
        }
      });

      it("starts with its title as the only h1", () => {
        const { meta, body } = page();
        expect(body.startsWith(`\n# ${meta.title}\n`)).toBe(true);
        expect(withoutCode(body).match(/^# /gm)).toHaveLength(1);
      });

      it("has no subtitle: no heading is followed by a lone line and then another heading", () => {
        const blocks = withoutCode(page().body).split(/\n{2,}/).map((b) => b.trim()).filter(Boolean);
        for (let i = 0; i + 2 < blocks.length; i++) {
          const lone = blocks[i].startsWith("#") && !blocks[i + 1].startsWith("#") && blocks[i + 2].startsWith("#") && !blocks[i + 1].includes("\n");
          expect(lone && blocks[i + 1].length < 120, `subtitle under "${blocks[i]}"`).toBe(false);
        }
      });

      it("links only to pages and headings that exist, or to absolute URLs", () => {
        const links = [...withoutCode(page().body).matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1]);
        for (const link of links) {
          if (/^https:\/\//.test(link)) continue;
          const m = /^(?:\.\/([a-z0-9-]+)\.md)?(?:#([a-z0-9_-]+))?$/.exec(link);
          expect(m && (m[1] || m[2]), `link ${link}`).toBeTruthy();
          const target = m![1] ?? slug;
          expect(bySlug.has(target), `link ${link}`).toBe(true);
          if (m![2]) expect(anchors(bySlug.get(target)!.body).has(m![2]), `anchor in ${link}`).toBe(true);
        }
      });

      it("links to this repository's files by absolute URL that point at files that exist", () => {
        const links = [...page().body.matchAll(/https:\/\/github\.com\/Rocapine\/rocalytics-sdk\/blob\/main\/([^)#\s]+)/g)].map((m) => m[1]);
        for (const rel of links) expect(fs.existsSync(path.join(ROOT, rel)), rel).toBe(true);
      });

      it("links to README sections that exist", () => {
        const readmeAnchors = anchors(read("README.md"));
        const links = [...page().body.matchAll(/https:\/\/github\.com\/Rocapine\/rocalytics-sdk#([a-z0-9_-]+)/g)].map((m) => m[1]);
        for (const a of links) expect(readmeAnchors.has(a), `README#${a}`).toBe(true);
      });
    });
  }
});

describe("docs/site: examples are the tested files, verbatim", () => {
  it.each([
    ["install", "examples/client.ts"],
    ["onboarding-and-paywalls", "examples/hand-coded-onboarding.ts"],
    ["onboarding-and-paywalls", "examples/native-paywall.ts"],
    ["feature-flags", "examples/flags.ts"],
  ])("%s shows %s", (slug, file) => {
    expect(bySlug.get(slug)!.body).toContain("```ts\n" + read(file) + "```");
  });
});

describe("docs/site: the pages name everything the code sends", () => {
  const reference = bySlug.get("event-reference")!.body;
  const typesSrc = read("src/client/types.ts");

  it("the event reference lists every attribution event name", () => {
    const union = /export type TrackEventName = ([^;]+);/.exec(typesSrc)![1];
    const names = [...union.matchAll(/"([a-z_]+)"/g)].map((m) => m[1]);
    expect(names.length).toBeGreaterThan(3);
    for (const n of names) expect(reference).toContain(`| \`${n}\` |`);
  });

  it("the event reference lists every property trackPurchase sends", () => {
    const client = read("src/client/client.ts");
    const block = /async trackPurchase[\s\S]*?const properties: Record<string, unknown> = \{([\s\S]*?)\n {4}\};/.exec(client)![1];
    // `key: value` lines, `{ key: value }` spreads and `{ key }` shorthands.
    const keys = [...block.matchAll(/(?:^\s+|\{ )([a-z_]+)(?::| \})/gm)].map((m) => m[1]);
    expect(keys).toEqual(expect.arrayContaining(["is_trial", "price", "currency_code", "purchase_type", "experimental"]));
    for (const k of keys) expect(reference).toContain(`| \`${k}\` |`);
  });

  it("the event reference lists every field of a product event and of a batch", () => {
    const schema = JSON.parse(read("docs/event-batch.schema.json"));
    for (const field of Object.keys(schema.properties.events.items.properties)) expect(reference).toContain(`| \`${field}\` |`);
    for (const field of Object.keys(schema.properties).filter((k) => k !== "events")) expect(reference).toContain(`\`${field}\``);
  });

  it("the event reference names the events product analytics adds itself", () => {
    const tracker = read("src/analytics/tracker.ts");
    const added = [...tracker.matchAll(/enqueue\("([^"]+)"/g)].map((m) => m[1]);
    expect(added).toEqual(["$identify"]);
    for (const n of added) expect(reference).toContain(`| \`${n}\` |`);
  });

  it("Identify users lists every identifier identify accepts", () => {
    const block = /export type IdentifyParams = \{([\s\S]*?)\n\};/.exec(typesSrc)![1];
    const keys = [...block.matchAll(/^\s+([a-z_]+)\?:/gm)].map((m) => m[1]);
    expect(keys.length).toBeGreaterThan(5);
    const page = bySlug.get("identify-users")!.body;
    for (const k of keys) expect(page).toContain(`| \`${k}\` |`);
  });
});

describe("docs/site ships in the package", () => {
  it("package.json files includes docs", () => {
    const pkg = JSON.parse(read("package.json"));
    expect(pkg.files).toContain("docs");
  });
});
