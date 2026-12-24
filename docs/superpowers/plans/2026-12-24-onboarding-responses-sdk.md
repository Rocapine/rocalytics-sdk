# v2 onboarding reporting Implementation Plan

**Status:** draft for review, 2026-12-24. No code yet.

Split with the bucketing plan (`2026-12-24-studio-bucketing-v2.md`, in this folder):
- **That plan:** `StudioInput` accepts `apiVersion`, `splitId`, `splitRevision` and `assignment`, and keeps them in the persisted run state, not on the v1 snapshot. The split columns on paywall presentations are stored by rocalytics-api. That PR merges before this one, since both edit `src/onboarding/input.ts`.
- **This plan:** what the onboarding tracker does with `apiVersion`.

## Rule

With `apiVersion` missing or `1`, the tracker behaves byte for byte as 0.15.0. Same requests to `onboarding-response`, same body, same retries. Existing tests stay green unchanged.

## Steps

1. **`docs/onboarding-events.schema.json`** (the contract lives here, the warehouse checks against it).
   - The four events, `onboarding_run_started`, `onboarding_step_viewed`, `onboarding_answered` and `onboarding_completed`, with their columns and deterministic `event_id` rules.
   - Plus a generated `onboarding-events.types.ts`, examples, and a contract page next to `onboarding-run-contract.md`.
   - This step must merge first, since the warehouse route and rocalytics-api's derive function test against it.
2. **Shared derivation.**
   - `src/onboarding/events.ts`: snapshot → events, the same rules as rocalytics-api's `_shared/onboardingEvents.ts`.
   - Both are tested against shared fixtures in `docs/onboarding-events.examples.ts`, so the v1 copy and v2 give identical rows.
3. **v2 sink.**
   - `src/client/onboardingEventsSink.ts` posts the events of each snapshot as a batch to `${ingestBaseUrl ?? "https://in.rocapine.io"}/v2/onboarding`.
   - Outcomes: 2xx is accepted. A 400 with `outcome: rejected` is dropped. Anything else is retried with the existing backoff and persisted queue.
4. **Version per run.**
   - `apiVersion` is read from the persisted run state, where the bucketing PR stores it, so a run keeps its version across relaunches. `run_started` takes `split_id`, `split_revision` and `assignment` from there too.
   - The tracker picks its sinks from it: `1` uses the v1 sink, `2` the v2 sink, `2_dual` both.
   - Under `2_dual` each sink retries on its own, and one failing never blocks the other.
5. **Tests.**
   - Each value, the fallback on a missing or unknown value, a relaunch mid-run, and a `2_dual` run where only one sink fails.
   - The 0.15.0 request snapshots, unchanged.
6. **Release.** A minor version bump with a changelog entry. Publishing to npm needs an explicit go.

## Not here

- `paywall_presentations` v2 is a later change, once onboarding has run.
- How runs reported through v2 feed demand-score is still open.
