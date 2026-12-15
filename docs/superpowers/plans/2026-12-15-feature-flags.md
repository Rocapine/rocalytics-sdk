# Feature flags: repo-level plan (rocalytics-sdk, rocalytics)

- **Date:** 2026-12-15
- **Spec:** [`../specs/2026-12-15-feature-flags.md`](../specs/2026-12-15-feature-flags.md), overview [specs/2026-12-15-feature-flags.md](../specs/2026-12-15-feature-flags.md)
- **Project plan:** [plans/2026-12-15-feature-flags.md](2026-12-15-feature-flags.md) (steps 2 and 5)
- **Where:** this repo; a copy stays in the project files.
- **Rule:** tests and build green; merged and published only on Paul's go.

## PR 1: contracts (can merge alone)

- `docs/flags-rules.schema.json` (JSON Schema 2020-12): `schema: 1`, `app_id`, `revision` (integer ≥ 1), `published_at`, `flags` map. Per flag: `state` on | off, `flag_revision`, `salt`, `control`, `variants` (key → any JSON), `audiences` (≥ 1; `id`, `filters`, `split` as `[variant, basis points]` pairs summing to 10000, Control last). Filter `attr` from the v1 list (Lens spec §6) or `custom.<name>`; `op` per attribute.
- `docs/event-batch.schema.json`: document `$exposure` and its six properties (no schema change: properties are free-form).
- `test/vectors/flags-vectors.json`: about 40 cases. Bucketing (known murmur3 outputs, edges 0 and 9999, a share raised from 20% to 30% only moves users out of Control), each filter and operator, unknown attribute, version comparison (`1.10.0` > `1.9.2`), Off, no file, unknown flag, and the reason and audience expected.

## PR 2: `@rocapine/rocalytics-sdk/flags`

1. `src/flags/murmur3.ts`: murmur3 x86 32-bit on UTF-8 bytes, seed 0, no dependency. Tested on the reference outputs.
2. `src/flags/evaluate.ts`: pure `evaluate(rules, key, unit, attrs) → { variant, value, reason, audience, flagRevision }`, the four steps of the spec §4. Version compare in `src/flags/version.ts`.
3. `src/flags/attributes.ts`: from the client's device context: `platform`, `app_version`, `os_version`, `country` and `language` from the locale, `days_since_install` from the roca id's first-launch time (stored by the client; add it if missing), `signed_in`, plus `custom.*` from `setAttributes`.
4. `src/flags/store.ts`: fetch `GET <baseUrl>/v1/flags/<app_id>` with `If-None-Match`, attest header when available; keep the last good file in the client's storage; ignore a lower `revision`; refuse over 256 KB; foreground refresh at most every 5 min. Session snapshot: the file in hand when `ready` resolves; a later file is stored for next launch, except flags now Off, which switch at once and fire `onChange`.
5. `src/flags/index.ts`: `RocalyticsFlags` (`ready` with `readyTimeoutMs`, `get(key, default)`, `setAttributes`, `onChange`, dev `overrides`). `get` checks the top-level JSON type against `default` (object, array, string, number, boolean) and falls back with diagnostic `flag_type_mismatch`.
6. `$exposure`: through the client's `track`, once per session per (flag, variant); none for overrides or when the client can't run (web).
7. `src/flags/react.ts`: `useFlag(key, default)`, subscribed to `onChange`.
8. Package: `exports["./flags"]`, typings, CHANGELOG, minor version.
9. Docs: `docs/site/sdk/feature-flags.md` (rendered on the Lens docs site): set up, wait on the splash, read a flag, values can differ per variant so read keys defensively (D2), no secrets in values, Off as kill switch.

**Tests:** shared vectors through `evaluate`; store (304, offline cold start uses the stored file, lower revision ignored, oversize refused, 5-min throttle); session snapshot and Off mid-session; `ready` timeout; type fallback; one `$exposure` per flag and variant per session, none for overrides; React hook re-render.

## PR 3: `rocalytics` skill (after the release)

`plugins/rocalytics/skills/setup-rocalytics/SKILL.md`: an optional "Feature flags" step: create `RocalyticsFlags` next to the client, await `flags.ready` in the splash (with the app's existing timeout), replace one hard-coded switch with `flags.get`, and list where to create the flag in Lens.

## Not here

Generated types (`rocalytics flags pull`), server-side evaluation, `user_id` as the unit.
