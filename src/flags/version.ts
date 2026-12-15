// Version strings as flag filters compare them: the leading dotted numbers, segment by segment.

/** The leading dotted numbers of `text` (`1.17-beta.3` -> [1, 17]), or null when it starts with none. */
export function parseVersion(text: unknown): number[] | null {
  if (typeof text !== "string") return null;
  const m = /^\d+(?:\.\d+)*/.exec(text);
  return m ? m[0].split(".").map(Number) : null;
}

/** -1, 0 or 1. A missing segment counts as 0, so 1.10 equals 1.10.0. */
export function compareVersions(a: number[], b: number[]): number {
  const n = Math.max(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
