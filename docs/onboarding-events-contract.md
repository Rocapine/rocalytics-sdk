# Onboarding events, schema_version 1

The same onboarding runs as the [run contract](onboarding-run-contract.md), sent as typed events to the warehouse ingest's `POST /v2/onboarding`. The machine-checkable shape is [onboarding-events.schema.json](onboarding-events.schema.json); the TypeScript types and the conversion are `toOnboardingEvents` and `toOnboardingEventsBatch` in `@rocapine/rocalytics-sdk/onboarding`.

## When they are sent

Only for a run that started with the Studio project's API version `2` or `2_dual`:

- `2`: the run is reported as events only.
- `2_dual`: the run is reported both ways, as events and as snapshots to `/onboarding-response`, so the two can be compared.
- Missing or `1`: snapshots to `/onboarding-response`, exactly as before. Builds that predate API version 2 always behave this way.

A run keeps the version it started with.

## The four events

| `type` | One per | `event_id` |
| --- | --- | --- |
| `onboarding_run_started` | run | `<run_id>` |
| `onboarding_step_viewed` | step entry | `<run_id>:s<ord>` |
| `onboarding_answered` | single, multi or numeric answer of an entry | `<run_id>:a<ord>:<question_key>` |
| `onboarding_completed` | completed run | `<run_id>:c` |

`ord` is the entry's position in the run, from 0. Text answers are never sent as events.

## Sending

- Each send carries every event the run's latest snapshot implies. The ids depend only on the run and the entry, so the warehouse keeps one row per id (the latest received), and a send that was lost is healed by the next one.
- A send happens whenever the tracker would send a snapshot, and a retry sends the same bytes (`sent_at` is the snapshot's).
- The batch carries `app_id`, `platform`, `roca_id`, `library_version` and `api_version` once for all its events.

## Answers from the ingest

- Any 2xx: accepted.
- A body `{"outcome": "rejected"}`: the batch is dropped for good.
- Anything else, including no answer: transient, the same batch is sent again.
