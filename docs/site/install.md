---
title: Install the SDK
section: sdk
order: 1
related: [identify-users, track-events, purchases]
summary: Add @rocapine/rocalytics-sdk to an Expo or React Native app, create the Rocalytics client and check that events arrive in Lens.
---

# Install the SDK

`@rocapine/rocalytics-sdk` is the package a Rocapine app uses to report to Rocalytics: installs, identifiers and purchases through the Rocalytics client, onboarding runs and paywall presentations through two trackers, and product events through product analytics. Everything it sends ends up in the Rocalytics warehouse, which Lens reads.

The package is public on npm. It has no runtime dependency, and it never throws: anything it declines to do is reported to an `onDiagnostic` handler, which defaults to `console.warn`.

## What you need

- An Expo or React Native app. The client's native modules have been checked against Expo SDK 54 to 57.
- The app's bundle id (iOS) and package name (Android), as in `app.json`.
- For product analytics, those ids on the warehouse ingest's allowlist (see [Check the allowlist](#check-the-allowlist)).

## Install the package

```sh
npx expo install @rocapine/rocalytics-sdk expo-application expo-crypto expo-device expo-network expo-secure-store
```

The `expo-*` modules are optional peers of the package, used only by the Rocalytics client (`/client`). An app that imports `/client` needs all of them; `expo-modules-core` comes with `expo`. An app that only imports the trackers or product analytics needs none.

For product analytics and to keep unsent data across a kill, also install a storage and the device locale:

```sh
npx expo install @react-native-async-storage/async-storage expo-localization
```

New native modules need a **new native build**. A JS update that reaches an older build without them leaves the client inert: nothing is sent and nothing crashes, and the cause goes to `onDiagnostic`.

## Create the client

Create one client per app, once, at module scope. It starts itself: it reads (or mints) the device's roca id, identifies the device and sends `install` once per device. Every method waits for that.

This is the package's own example, type-checked and run by its test suite:

```ts
import { createRocalyticsOnboardingSink, getEventId, RocalyticsClient } from "@rocapine/rocalytics-sdk/client";
import { onboardingRun, type KeyValueStorage, type RunContextInput } from "@rocapine/rocalytics-sdk/onboarding";

// 1. One client per app, created once at startup. It starts itself: it reads
//    (or mints) the device's roca id, identifies the device, and sends
//    `install` once per device. Every method waits for that.
export const rocalytics = new RocalyticsClient();

// 2. Identifiers, whenever the app learns them. Null values are dropped.
export async function onSignedIn(userId: string, revenueCatId: string | null) {
  await rocalytics.identify({ user_id: userId, revenue_cat_id: revenueCatId });
}

// 3. A purchase. Pass the purchase SDK's product and transaction objects as
//    they are: they are forwarded whole, and the product id is read from
//    `product.productIdentifier` unless you pass `productId`.
export async function onPurchase(
  product: { productIdentifier: string },
  transaction: { originalTransactionIdentifier: string },
  price: number,
  currency: string,
  isTrial: boolean,
) {
  const originalTransactionIdentifier = transaction.originalTransactionIdentifier;
  await rocalytics.trackPurchase({ isTrial, value: price, currency, originalTransactionIdentifier, product, transaction });
  // The id Rocalytics uses when it forwards the conversion, to deduplicate it
  // against one the app sends to an ad network itself.
  return getEventId("purchase", { original_transaction_identifier: originalTransactionIdentifier });
}

// 4. Onboarding progress, reported through the run tracker and delivered to Rocalytics.
export function setUpOnboardingTracking(storage: KeyValueStorage, context: () => RunContextInput) {
  onboardingRun.configure({ sink: createRocalyticsOnboardingSink(rocalytics), context, storage });
}
```

Import the module that creates the client from the app's root layout (`app/_layout.tsx` with expo-router, else `App.tsx`), so the client starts at launch rather than at first use. A side-effect import is enough:

```ts
import "@/services/analytics/rocalytics";
```

Then:

1. Call `identify` wherever the app learns an identifier: [Identify users](./identify-users.md).
2. Report every purchase once: [Purchases](./purchases.md).
3. Send product events: [Track events](./track-events.md).
4. Report onboarding runs and paywall presentations, if the app has them: [Onboarding and paywalls](./onboarding-and-paywalls.md).

## The package's entry points

| Import | What it is |
|---|---|
| `@rocapine/rocalytics-sdk/client` | The Rocalytics client: install, identify, purchases, and the sinks that deliver the trackers' data to Rocalytics. Needs the Expo peers. |
| `@rocapine/rocalytics-sdk/analytics` | Product events, batched to the warehouse (`track`, `setUserId`, `identify`, `reset`). Experimental. |
| `@rocapine/rocalytics-sdk/onboarding` | The onboarding run tracker. |
| `@rocapine/rocalytics-sdk/paywall` | The paywall presentation tracker. |
| `@rocapine/rocalytics-sdk/core` | Building blocks for custom sinks. No stability promise. |

`/analytics`, `/onboarding` and `/paywall` never import `/client`, so an app that only uses them bundles no native module.

## Check the allowlist

The warehouse ingest only accepts batches from allowlisted app ids, and refuses the others for good: events sent before the app is allowlisted are lost. Check each production id before shipping product analytics:

```sh
for id in com.example.app com.example.app.android; do
  curl -s -X POST https://ingest.rocapi.ne/v1/batch -H 'content-type: application/json' -d "{\"app_id\":\"$id\"}"; echo "  <- $id"
done
```

- `bad platform`: allowlisted (the probe sends no event).
- `unknown app_id`: not allowlisted. The id has to be added to the warehouse (`rocalytics-warehouse`) and applied before a build that sends events ships.

Development variants (`<id>.dev`, `<id>.preview`) are normally not allowlisted, and their batches are refused.

## Prove the app is genuine (optional)

The client can attach an App Attest (iOS) or Play Integrity (Android) token to its requests, so Rocalytics can tell the real app from a script. It is off until the app installs `@expo/app-integrity`:

```sh
npx expo install @expo/app-integrity
```

```json
"ios": { "entitlements": { "com.apple.developer.devicecheck.appattest-environment": "production" } }
```

Enable the App Attest capability on the bundle id in the Apple Developer portal and rebuild. On Android, pass the Google Cloud project number the app requests Play Integrity tokens with: `new RocalyticsClient({ attest: { cloudProjectNumber: "123456789" } })`. Product analytics sends the token too when given `headers: (batch) => rocalytics.attestHeaders(batch)`.

Simulators, emulators, builds without the module and devices that cannot attest send no token and work as before. The full rules are in the README's [Attestation](https://github.com/Rocapine/rocalytics-sdk#attestation) section.

## Check that it works

1. Run a development build on a device or simulator.
2. Open Lens, pick the app's project and open **Live**: the device's events appear as they are sent.
3. If nothing arrives, look at the console: every refusal is a `[rocalytics-sdk]` diagnostic with a code saying why (`native-modules-unavailable`, `invalid-name`, `rejected`, …).

Product events are sent in batches, at most every 15 seconds. Call `analytics.flush()` to send them at once.

## Coming from a copied `rocalytics.client.ts`

Replace the copied file with the package's client under the same exported name, so call sites keep working. The class and type names are unchanged, and the stored roca id and install flag are read from the copied client's keys, so no device gets a new id or sends `install` twice. Check the README's [migration table](https://github.com/Rocapine/rocalytics-sdk#migrating-from-a-copied-rocalyticsclientts) for the few calls that changed.
