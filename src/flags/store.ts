// The rules file on the device: the last good one kept in storage, and the fetch that replaces it.

import type { Diagnostic } from "../core/diagnostics";
import type { KeyValueStorage } from "../core/storage";
import { utf8ByteLength } from "../core/text";
import { MAX_RULES_BYTES, type RulesFile } from "./contract";

export interface StoredRules {
  etag: string | null;
  file: RulesFile;
}

export type FlagsFetch = (
  url: string,
  init: { method: "GET"; headers: Record<string, string> },
) => Promise<{ status: number; headers: { get(name: string): string | null }; text(): Promise<string> }>;

/** Whether `value` has the shape evaluation relies on. The schema itself is Lens's to keep. */
export function isRulesFile(value: unknown): value is RulesFile {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  if (v.schema !== 1 || !Number.isInteger(v.revision) || !v.flags || typeof v.flags !== "object" || Array.isArray(v.flags)) return false;
  for (const flag of Object.values(v.flags as Record<string, unknown>)) {
    if (!flag || typeof flag !== "object") return false;
    const f = flag as Record<string, unknown>;
    if ((f.state !== "on" && f.state !== "off") || typeof f.salt !== "string" || typeof f.control !== "string") return false;
    if (!f.variants || typeof f.variants !== "object" || !Array.isArray(f.audiences) || f.audiences.length === 0) return false;
    for (const a of f.audiences as unknown[]) {
      const au = a as Record<string, unknown> | null;
      if (!au || typeof au.id !== "string" || !Array.isArray(au.filters) || !Array.isArray(au.split)) return false;
      for (const s of au.split as unknown[]) if (!Array.isArray(s) || typeof s[0] !== "string" || !Number.isInteger(s[1])) return false;
    }
  }
  return true;
}

export type FetchOutcome =
  | { kind: "updated"; stored: StoredRules }
  | { kind: "unchanged" }
  | { kind: "none" }
  | { kind: "failed" };

export async function readStored(storage: KeyValueStorage | undefined, key: string, report: (d: Diagnostic) => void): Promise<StoredRules | null> {
  if (!storage) return null;
  try {
    const raw = await storage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as StoredRules;
    return parsed && isRulesFile(parsed.file) ? { etag: typeof parsed.etag === "string" ? parsed.etag : null, file: parsed.file } : null;
  } catch (error) {
    report({ code: "flags-storage-failed", message: `the stored rules file could not be read: ${String(error)}` });
    return null;
  }
}

export async function writeStored(storage: KeyValueStorage | undefined, key: string, stored: StoredRules, report: (d: Diagnostic) => void): Promise<void> {
  if (!storage) return;
  try {
    await storage.setItem(key, JSON.stringify(stored));
  } catch (error) {
    report({ code: "flags-storage-failed", message: `the rules file could not be stored: ${String(error)}` });
  }
}

/**
 * GET the app's rules file. 304 is unchanged, 404 is no file at all, anything else that is not a
 * readable file under 256 KB is a failure: the caller keeps what it has.
 */
export async function fetchRules(
  fetch: FlagsFetch,
  url: string,
  headers: Record<string, string>,
  report: (d: Diagnostic) => void,
): Promise<FetchOutcome> {
  try {
    const res = await fetch(url, { method: "GET", headers: { accept: "application/json", ...headers } });
    if (res.status === 304) return { kind: "unchanged" };
    if (res.status === 404) return { kind: "none" };
    if (res.status !== 200) {
      report({ code: "flags-fetch-failed", message: `the rules file request answered ${res.status}` });
      return { kind: "failed" };
    }
    const text = await res.text();
    if (utf8ByteLength(text) > MAX_RULES_BYTES) {
      report({ code: "flags-rules-too-large", message: `the rules file is over ${MAX_RULES_BYTES} bytes; the last good one is kept` });
      return { kind: "failed" };
    }
    const file: unknown = JSON.parse(text);
    if (!isRulesFile(file)) {
      report({ code: "flags-rules-invalid", message: "the rules file does not have the expected shape; the last good one is kept" });
      return { kind: "failed" };
    }
    return { kind: "updated", stored: { etag: res.headers.get("etag"), file } };
  } catch (error) {
    report({ code: "flags-fetch-failed", message: String(error) });
    return { kind: "failed" };
  }
}
