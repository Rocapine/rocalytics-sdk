---
title: Onboarding and paywalls
section: sdk
order: 5
related: [purchases, install, event-reference]
summary: Report onboarding runs (screens, answers, completion) and paywall presentations (shown, purchased, dismissed) with the SDK's two trackers, for Studio-served and hand-coded flows.
---

# Onboarding and paywalls

Two trackers report what a user went through before paying:

- the **onboarding run tracker** (`/onboarding`): which screens of an onboarding were shown, the answers given, and whether it was completed;
- the **paywall presentation tracker** (`/paywall`): each time a paywall is shown, and how it ended.

Both deliver to Rocalytics through a sink from the client, keep what they have not sent in storage, and never throw.

## Onboarding runs

A run is one pass through an onboarding. The app declares every screen the flow can show (its manifest), then reports each screen as it is shown and left. There is no skip call: a declared screen that was never shown counts as skipped once the run moved past it.

Send runs to Rocalytics by configuring the tracker with the client's sink, once at start-up:

```ts
import { createRocalyticsOnboardingSink } from "@rocapine/rocalytics-sdk/client";
import { onboardingRun } from "@rocapine/rocalytics-sdk/onboarding";

onboardingRun.configure({ sink: createRocalyticsOnboardingSink(rocalytics), context: trackingContext, storage: AsyncStorage });
```

`context` is read once per run: `{ appVersion, build, platform, osVersion, locale, timezone }`. Use the language the flow is shown in as `locale`, the in-app one if the app has a language picker.

### A Studio-served onboarding

When the onboarding comes from Onboarding Studio through `@rocapine/react-native-onboarding`, every step renders through the app's own step route, which is where the run is started and each step entered and exited. Start the run with the served steps and the Studio's ids from the onboarding's metadata:

```ts
const run = onboardingRun.start({
  onboarding: { key: metadata.id, version: fingerprint(steps) }, // a version that changes when the served steps do
  manifest: { steps: steps.map((s) => ({ stepKey: s.id })) },
  studio: {
    onboardingId: metadata.id,
    audienceId: metadata.audienceId,
    draft: metadata.draft,
    variantKey: metadata.variantKey, // the served Studio variant: "main" for the parent onboarding
    deploymentId: metadata.deploymentId == null ? null : String(metadata.deploymentId),
  },
});
```

The Studio variant and deployment need react-native-onboarding 1.78.0 or later. Claude's skill for setting up the SDK wires the whole step route for you.

### A hand-coded onboarding

An onboarding written in app code reports the same way. This is the package's own example, type-checked and run by its test suite:

```ts
import { createHttpSink, onboardingRun, type KeyValueStorage, type OnboardingRun, type StartOptions } from "@rocapine/rocalytics-sdk/onboarding";

// 1. Once, at app startup.
export function setUpTracking(storage: KeyValueStorage, device: { appVersion: string; build: string; osVersion: string }) {
  onboardingRun.configure({
    sink: createHttpSink({
      url: "https://collector.example.com/v1/onboarding-runs",
      headers: { authorization: "Bearer <install token>" },
    }),
    context: () => ({
      appVersion: device.appVersion,
      build: device.build,
      platform: "ios",
      osVersion: device.osVersion,
      locale: "en-US",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
    storage, // e.g. AsyncStorage: lets a run survive the app being killed
  });
}

// 2. When the onboarding opens: resume the killed run if the app restores
//    the user's position, otherwise start a new one. resume() waits for
//    storage however long it takes, so stop waiting after a few seconds.
const MAIN: StartOptions = {
  onboarding: { key: "main", version: "3" },
  // Every screen the flow can show, in order. Alternatives at one position share a slot.
  manifest: {
    steps: [
      { stepKey: "welcome" },
      { stepKey: "goal" },
      { stepKey: "level_beginner", slot: "level" },
      { stepKey: "level_advanced", slot: "level" },
      { stepKey: "notifications" },
      { stepKey: "done" },
    ],
  },
  properties: { signup_source: "email" },
};

export async function openOnboarding(restorePosition: boolean, resumeTimeoutMs = 3000): Promise<OnboardingRun> {
  // Passing the options resumes only a killed run of this same onboarding.
  const resumed = restorePosition ? await resumeWithin(MAIN, resumeTimeoutMs) : null;
  // Resumed: show the screen your own navigation state restored. The tracker
  // records it as a new entry for its last recorded step (none if truncated).
  if (resumed) return resumed;
  return onboardingRun.start(MAIN);
}

function resumeWithin(options: StartOptions, ms: number): Promise<OnboardingRun | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)));
  return Promise.race([onboardingRun.resume(options), timeout]).finally(() => clearTimeout(timer));
}

// 3. Each screen reports when it is shown and when the user leaves it.
//    A screen the flow does not show is simply never entered: there is no
//    skip call. A screen shown again after going back is entered again.
export function walkThrough(run: OnboardingRun, goal: "practice" | "learn", notificationsGranted: boolean) {
  run.enterStep("welcome");
  run.exitStep("welcome");

  run.enterStep("goal");
  run.exitStep("goal", { answers: [{ questionKey: "goal", kind: "single", value: goal }] });

  const level = goal === "practice" ? "level_advanced" : "level_beginner";
  run.enterStep(level);
  run.exitStep(level, { answers: [{ questionKey: "daily_minutes", kind: "numeric", value: 15, unit: "minute" }] });

  if (!notificationsGranted) {
    run.enterStep("notifications");
    run.exitStep("notifications", { answers: [{ questionKey: "notifications", kind: "single", value: "allowed" }] });
  }

  run.enterStep("done");
  run.complete();
}

// 4. When the app moves to the background (React Native: AppState "background").
export function onAppBackground(run: OnboardingRun) {
  run.background();
}
```

Rules that matter for the funnel in Lens:

- **Change `onboarding.version` whenever the manifest or a question's keys change.** The funnel is read per version, so two different flows never mix under one.
- **Answers are stable option keys**, never the label shown on screen.
- **Each `start` is a new run**, a replay included. A run left unfinished counts as quit.
- **Call `complete()`** when the onboarding is finished. It is final.
- **Report a flow once**: through the tracker, or through the client's older `trackOnboarding`, not both. Moving from one to the other, keep the same step and question keys. And do not send `onboarding_completed` yourself for a flow reported through the sink: the sink sends it once per completed run.

The full rules, the payload and the tracker's limits are in the [onboarding run contract](https://github.com/Rocapine/rocalytics-sdk/blob/main/docs/onboarding-run-contract.md) and the README's [API section](https://github.com/Rocapine/rocalytics-sdk#api).

## Paywalls

A presentation is one paywall shown to a user. The tracker reports it as up to three snapshots: when it starts, when it is shown, and how it ended (`purchased`, `dismissed`, `error`). A call refused before a paywall was chosen sends nothing.

Create the tracker once and hand it to the paywall host as its `observer`. This is the package's own example, type-checked by its test suite:

```ts
import { createPaywallTracker, type KeyValueStorage } from "@rocapine/rocalytics-sdk/paywall";
import { RocalyticsClient, createRocalyticsPaywallSink } from "@rocapine/rocalytics-sdk/client";

// Once, at app startup. Pass `paywallTracker` to the paywall host as `observer`:
//   <PaywallProvider observer={paywallTracker} customScreens={SCREENS}>…</PaywallProvider>
export function setUpPaywallTracking(rocalytics: RocalyticsClient, storage: KeyValueStorage, device: { appVersion: string; build: string; platform: "ios" | "android"; osVersion: string; locale: string }) {
  return createPaywallTracker({
    sink: createRocalyticsPaywallSink(rocalytics),
    context: () => ({
      appVersion: device.appVersion,
      build: device.build,
      platform: device.platform, // e.g. Platform.OS
      osVersion: device.osVersion,
      locale: device.locale, // the device locale, e.g. from expo-localization
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    }),
    storage, // e.g. AsyncStorage: an unsent snapshot survives the app being killed
  });
}

// In a custom paywall screen, report the purchase with its join key:
//   complete({ status: "purchased", transaction: {
//     originalTransactionIdentifier,  // the SAME value passed to Rocalytics' purchase call; iOS join key
//     purchaseToken: result.transaction.purchaseToken ?? undefined,    // Android join key: required to attribute proceeds
//     productId: result.productIdentifier,
//   } });
// A restore or a web redemption is not a new purchase:
//   complete({ status: "purchased", transaction: { restored: true } });
```

- **Every exit path calls `complete()`**: a purchase, a restore, the close button.
- **Join keys.** No price is ever sent. A presentation's revenue comes from store transactions, joined on the key its `complete` reports: `originalTransactionIdentifier` on iOS (the same value passed to [`trackPurchase`](./purchases.md)), `purchaseToken` on Android. A purchase without its platform's key counts as a conversion and earns no revenue.
- **Restores** are reported as `{ restored: true }`. They are not conversions.
- **Paywalls the Studio does not serve.** For a third-party paywall service, call the tracker's `start()` with `provider: "external"`, its `placement` and `externalPaywallId`; for a paywall the app renders itself, `provider: "native"` and its `externalPaywallId`.

The payload is the [paywall presentation contract](https://github.com/Rocapine/rocalytics-sdk/blob/main/docs/paywall-presentation-contract.md).

## Known gaps

- A purchase made through a Studio composable paywall (`revenueCatProductProvider`) reaches `trackPurchase`, but its presentation carries no transaction id, so it counts as a conversion without revenue.
- A `Paywall` step of an onboarding is not linked to its onboarding run: the two are reported apart.
