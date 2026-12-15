# Feature flags: SDK

- **Asked by:** Paul, 2026-12-15
- **Status:** draft, for review
- **Repos:** `Rocapine/rocalytics-sdk` (the `@rocapine/rocalytics-sdk` package and its schemas), `Rocapine/rocalytics` (the `setup-rocalytics` skill)
- **Project overview:** [2026-12-15-feature-flags.md](2026-12-15-feature-flags.md)
- **Note:** `rocalytics-sdk` is not one of the repos this project's cloud threads can reach today; building it needs it attached (or a thread on Paul's Mac).

## 1. What the SDK owns

Fetching the app's rules file, keeping it on disk, choosing each flag's variant on the device, giving app code a typed value, and sending `$exposure`. It also owns the rules file schema (`docs/flags-rules.schema.json`), next to `docs/event-batch.schema.json`.

## 2. API (new subpath `@rocapine/rocalytics-sdk/flags`)

```ts
import { RocalyticsFlags } from "@rocapine/rocalytics-sdk/flags";

export const flags = new RocalyticsFlags(rocalyticsClient, {
  readyTimeoutMs: 2000,           // how long `ready` may wait for the first fetch
  overrides: __DEV__ ? devOverrides : undefined,
});

await flags.ready;                 // resolves after the first fetch, the cached file, or the timeout
const cta = flags.get("signup_cta", { label: "Create account", style: "outline", showTrialBadge: false, trialDays: 0 });
flags.setAttributes({ plan: "free" });   // custom.<name> filters
flags.onChange(() => ...);               // a flag was turned Off mid-session
```

- `get(key, default)` is synchronous and never throws. It returns the variant's value, or `default` when there is no file yet, the flag isn't in it, or the value's JSON type differs from `default` (then a diagnostic `flag_type_mismatch`).
- A React hook `useFlag(key, default)` re-renders on `onChange`.
- Values are typed from `default`. Generated types (`rocalytics flags pull`) are a later addition.

## 3. Fetch and cache

- `GET <baseUrl>/v1/flags/<app_id>` with `If-None-Match`, at start (after the client's roca id is ready) and on each return to foreground, at most every 5 minutes. `baseUrl` is the client's existing one (`in.rocapine.com`). The attest token is sent when the client has one; the edge doesn't require it.
- The last good file is stored with the client's existing storage, keyed by app id. A start without network uses it.
- A response with `revision` lower than the stored one is ignored.
- **When changes apply:** the file in hand when `ready` resolves decides values for the whole session. A file fetched later is stored for the next launch, except that a flag now Off switches to Control at once and fires `onChange` (the kill switch).

## 4. Evaluation

For flag `f` and unit `u` (`roca_id`, decided by Paul 2026-12-15):

1. Not in the file → `default`, reason `unknown_flag`. No file → `default`, reason `no_rules`.
2. `state = "off"` → Control, reason `flag_off`.
3. First audience whose filters all match (AND). The last audience has none, so one always matches.
4. bucket = murmur3_32(UTF-8 of `<salt>/<u>`, seed 0) mod 10000. Walk `split` in order, adding basis points; the first variant whose running total is greater than the bucket wins. Reason `matched`.

Filter attributes come from the client's device context (platform, app version, OS version, locale → country and language, install time → days since install, user id → signed in) and from `setAttributes`. A filter on an attribute the device doesn't know does not match.

Test vectors (salt, unit, attributes, rules → variant) are a JSON file in the SDK repo, used by the SDK's tests and Lens's compiler tests.

## 5. `$exposure`

Sent with the client's normal `track` path (batched, retried, deduplicated on `event_id`), the first time in a session that `get` returns a given flag with a given variant. Properties: `flag`, `variant`, `reason`, `audience`, `flag_revision`, `rules_revision` (overview §5). Not sent for overrides. Calls for the same flag in the same session send nothing more, unless the variant changes (a flag turned Off).

## 6. Dev overrides

`overrides: { signup_cta: "b" }` (variant key) or a raw value, dev builds only. Shown in diagnostics; no `$exposure`.

## 7. Size and safety

The file is public to anyone who knows the app id, like every client-side flag tool. The docs and the Lens editor say: no secrets in variant values. The SDK refuses a file over 256 KB (diagnostic) and keeps the last good one.

## 8. Docs and skill

- `README` / docs page "Feature flags" in the SDK repo (rendered on the Lens docs site).
- `rocalytics/plugins/rocalytics/skills/setup-rocalytics`: an optional "flags" step (create the `RocalyticsFlags` instance, wait for `ready` on the splash, replace a hard-coded switch with `flags.get`).
- CHANGELOG entry and a minor version bump.

## 9. Tests

Bucketing against the shared vectors, filters (each attribute and operator, unknown attribute), the type check, `ready` timeout, stored file on a cold start offline, lower revision ignored, Off applied mid-session with `onChange`, one `$exposure` per flag and variant per session.
