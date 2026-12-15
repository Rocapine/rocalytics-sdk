---
title: Event reference
section: sdk
order: 7
related: [track-events, purchases, identify-users]
summary: Every event and field the SDK sends, the attribution events of the Rocalytics client and the product events of product analytics, as they reach the warehouse.
---

# Event reference

The SDK sends two kinds of events, to two places:

| | Attribution events | Product events |
|---|---|---|
| Sent by | The client (`/client`): `track`, `trackPurchase`, and the client itself | Product analytics (`/analytics`): `track`, `identify` |
| Names | A fixed list, below | Any name the app chooses |
| Goes to | rocalytics-api `/track`, which forwards conversions to the ad networks | The warehouse ingest, `/v1/batch` |
| Delivery | One request per event, deduplicated on its `deduplication_id` | Batched, at least once, deduplicated on `event_id` |

Onboarding runs and paywall presentations are not events: they are snapshots, described in [Onboarding and paywalls](./onboarding-and-paywalls.md).

## Attribution events

`rocalytics.track(name, properties)` accepts only these names; the API refuses any other.

| Event | Sent | Properties |
|---|---|---|
| `install` | By the client, once per device, on its first launch. | `install_time` |
| `purchase` | By `trackPurchase`, once per original transaction. | See [Purchase properties](#purchase-properties). |
| `onboarding_completed` | By the onboarding sink, once per completed run. Do not send it yourself for a flow on the sink. | none |
| `subscription_started` | By the app, with `track`. | the app's own |
| `trial_started` | By the app, with `track`. | the app's own |

Each event carries a `deduplication_id`. `purchase` uses `<roca_id>-purchase-<original transaction id>`, `onboarding_completed` uses `<roca_id>-onboarding_completed-<run id>`; every other event uses `<roca_id>-<name>`, so it counts once per device. Each also carries the device's context (model, OS, screen, timezone, locale, app version and build).

### Purchase properties

| Property | From | |
|---|---|---|
| `is_trial` | `isTrial` | |
| `original_transaction_identifier` | `originalTransactionIdentifier` | |
| `product_id` | `productId`, else `product.productIdentifier` | |
| `price` | `value` | `0` for a free trial. |
| `currency_code` | `currency` | ISO 4217. |
| `purchase_type` | `purchaseType` | Only for a purchase that is not an ordinary one: `upsell`. |
| `experimental` | `product`, `transaction`, `redemptionResult` | The purchase SDK's objects, forwarded whole under `product`, `transaction` and `redemption_result`. Omitted when none is given. |

### Custom events

`rocalytics.trackCustomEvent(name, properties, dedupSuffix?)` sends an event with any name. It is not stored as an analytics event: the API passes it on to drive automations (an email, a push), with its properties as template variables. It is deduplicated on `<roca_id>-<name>`, plus `-<dedupSuffix>` when given, so a recurring event needs a suffix (a date, say).

## Product events

`analytics.track(name, properties)` queues one event. Each event in a batch has these fields:

| Field | |
|---|---|
| `event_id` | Unique per event, and kept on a retry: the warehouse deduplicates on it. |
| `name` | The event name, 1 to 128 characters. |
| `time` | Device time of the event, in milliseconds since the epoch. The ingest corrects it when the device clock is off by more than 5 minutes. |
| `roca_id` | The device's id, from the client. |
| `user_id` | The app's account id, from `setUserId`. |
| `session_id` | The session's start, in milliseconds since the epoch. |
| `app_version` | From `context`. |
| `os_version` | From `context`. |
| `locale` | From `context`. |
| `properties` | The event's properties, at most 32 KB as JSON. |
| `user_properties` | Only on `$identify` events: what `identify` set, at most 32 KB as JSON. |

A batch adds, once for all its events, `app_id` (bundle id or package name), `platform` (`ios`, `android` or `web`), `sent_at` (device time at send) and `sdk` (`rocalytics-sdk/<version>`). The normative shape is the [event batch schema](https://github.com/Rocapine/rocalytics-sdk/blob/main/docs/event-batch.schema.json).

### Events the SDK adds

| Event | Sent | |
|---|---|---|
| `$identify` | By `analytics.identify(userProperties)`. | Carries the user properties in `user_properties`, and empty `properties`. |
| `$exposure` | By [feature flags](./feature-flags.md), the first time in a session that `flags.get` returns a flag with a given variant. | See [Exposure properties](#exposure-properties). |

### Exposure properties

| Property | |
|---|---|
| `flag` | The flag's key. |
| `variant` | The variant served, or `$default` when the app got its code default (`no_rules`, `unknown_flag`). |
| `reason` | `matched` (an audience gave this variant), `flag_off` (the flag is Off: control), `no_rules` (no rules file on the device yet), `unknown_flag` (the flag is not in the file). |
| `audience` | The audience that matched; null unless `matched`. |
| `flag_revision` | The flag's revision that decided it; null without one. |
| `rules_revision` | The revision of the rules file on the device; null without one. |

No `$exposure` is sent for a dev override. An exposure is not a user action: it never makes a day active in Lens.

Product analytics sends no session start or end event, and no screen or install event of its own: the client's `install` covers installs.

## Naming

Event and property names follow [Naming events](./track-events.md#naming-events): `object_action` in snake_case, stable values, no personal data, and an existing Amplitude name kept as it is.
