---
title: Track events
section: sdk
order: 3
related: [event-reference, identify-users, install]
summary: Send product events to the warehouse with the SDK's product analytics, alongside Amplitude while an app moves over, and name them so they read well in Lens.
---

# Track events

Product events are what a user does in the app: a workout started, a recipe saved, a screen opened. The SDK's product analytics (`@rocapine/rocalytics-sdk/analytics`) queues them on the device and sends them in batches to the warehouse ingest, and Lens charts them. Its calls are Amplitude's, so moving an app over is a rename.

Product analytics is separate from the client's `track`, which only carries the attribution events Rocalytics needs (`install`, `purchase`, …). See the [Event reference](./event-reference.md) for both.

## Set it up

One instance per app, at module scope, next to the client:

```ts
import { createAnalytics } from "@rocapine/rocalytics-sdk/analytics";
import AsyncStorage from "@react-native-async-storage/async-storage";
import * as Application from "expo-application";
import { getRandomValues } from "expo-crypto";
import { getLocales } from "expo-localization";
import { AppState, Platform } from "react-native";
import { rocalytics } from "./rocalytics"; // the module that creates the client

export const analytics = createAnalytics({
  appId: Application.applicationId!, // bundle id / package name: must be allowlisted
  platform: Platform.OS === "ios" ? "ios" : "android",
  rocaId: () => rocalytics.rocaId, // events tracked before it resolves are kept (with storage, about a minute per launch)
  headers: (batch) => rocalytics.attestHeaders(batch), // optional: the attestation token
  context: () => ({
    appVersion: Application.nativeApplicationVersion,
    osVersion: String(Platform.Version),
    locale: getLocales()[0]?.languageTag ?? null,
  }),
  storage: AsyncStorage, // unsent events survive the app being killed
  getRandomValues, // Hermes has no crypto global: without it, event ids use Math.random
});

AppState.addEventListener("change", (state) => {
  if (state === "background") void analytics.flush();
});
```

- `appId` must be on the ingest's allowlist, or every batch is refused and lost: see [Check the allowlist](./install.md#check-the-allowlist).
- Pass `getRandomValues`: importing `expo-crypto` alone does not give Hermes a `crypto` global.
- Flushing when the app goes to the background sends what is queued before the system suspends it.

## Calls

| Amplitude | SDK |
|---|---|
| `amplitude.track(name, properties)` | `analytics.track(name, properties)` |
| `amplitude.setUserId(id)` | `analytics.setUserId(id)` (`null` clears it) |
| `amplitude.identify(new Identify().set(k, v))` | `analytics.identify({ k: v })` |
| `amplitude.reset()` | `analytics.reset()` |

```ts
analytics.track("workout_started", { workout: "abs", duration_min: 12 });
```

None of them throws or blocks. Where to call `setUserId`, `identify` and `reset`: [Identify users](./identify-users.md).

## Next to Amplitude

While an app still sends to Amplitude, keep Amplitude and send every event to both, through the app's one analytics wrapper:

```ts
export function track(name: string, properties?: Record<string, unknown>) {
  amplitude.track(name, properties);
  analytics.track(name, properties);
}
```

If the app has no wrapper yet, create one and move the direct `amplitude.*` calls onto it. Keep the event names the app already sends to Amplitude, unchanged: Lens shows Amplitude's history and the SDK's events as one series only when the names match. Amplitude is removed in a later, separate change, once both sources have been compared.

## Naming events

- **`object_action`, in snake_case, past tense:** `workout_started`, `recipe_saved`, `paywall_dismissed`. Starting with the object keeps its events side by side in any sorted list.
- **Properties in snake_case**, with units in the name when there is one: `duration_min`, `price_eur`.
- **Stable values.** Send option keys (`"abs"`), never the label shown on screen, which changes with the language.
- **No personal data** in names, properties or user properties: no emails, phone numbers, names or free text a user typed. Anyone reading Lens, and Claude through Lens, can see property values.
- **An existing Amplitude name wins** over these rules: renaming an event cuts its history in two.

Names are 1 to 128 characters; a name outside that is dropped and reported as `invalid-name`. Properties are any JSON object up to 32 KB.

## How events are sent

- **Batches:** at 50 queued events, every 15 seconds, and on `flush()`. One batch is in flight at a time, at most 500 events per request.
- **At least once:** a failed send keeps the batch and retries it with backoff (1 s, doubling, capped at 60 s), with the same event ids. The warehouse removes duplicates on `event_id`.
- **Offline:** up to 1,000 events are kept (`maxQueue`); beyond that the oldest are dropped and `queue-full` is reported.
- **Sessions:** a new session starts after 5 minutes without an event, as in Amplitude React Native. `session_id` is the session's start time in milliseconds. No session start or end event is sent.
- **Refused for good:** a batch the ingest refuses (an app id not on the allowlist, for example) is dropped and reported as `rejected`.

Batches go to `https://in.rocapine.io/v1/batch` (the ingest worker, which passes them unchanged to the warehouse ingest). Their shape is the [event batch schema](https://github.com/Rocapine/rocalytics-sdk/blob/main/docs/event-batch.schema.json).
