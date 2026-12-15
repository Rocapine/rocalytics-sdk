---
title: Feature flags
section: sdk
order: 6
related: [track-events, event-reference, install]
summary: Read feature flags written in Lens to turn a feature on or off, roll it out to a share of users, or give an audience its own value, without a release.
---

# Feature flags

A flag is written in Lens and read in the app with `flags.get(key, default)`. The SDK fetches the app's rules file, keeps it on the device, and picks each flag's variant itself, so a read is synchronous, never waits on the network, and works offline. Every first read of a flag in a session leaves an `$exposure` event in the warehouse.

## Set it up

```ts
import { createAnalytics } from "@rocapine/rocalytics-sdk/analytics";
import { RocalyticsClient } from "@rocapine/rocalytics-sdk/client";
import { type AppStateLike, createUseFlag, type ReactLike, RocalyticsFlags } from "@rocapine/rocalytics-sdk/flags";
import type { KeyValueStorage } from "@rocapine/rocalytics-sdk/onboarding";

// In an app, these come from react, react-native and @react-native-async-storage/async-storage.
declare const React: ReactLike;
declare const AppState: AppStateLike;
declare const AsyncStorage: KeyValueStorage;

export const rocalytics = new RocalyticsClient({ baseUrl: "https://in.rocapine.com" });
export const analytics = createAnalytics({ appId: "com.example.app", platform: "ios", rocaId: () => rocalytics.rocaId, storage: AsyncStorage });

// 1. One instance per app, next to the client. `$exposure` goes through product analytics.
export const flags = new RocalyticsFlags(rocalytics, {
  analytics,
  storage: AsyncStorage,
  appState: AppState,
  readyTimeoutMs: 2000,
});

// 2. On the splash screen, before the first screen that reads a flag.
export async function beforeFirstScreen() {
  await flags.ready;
}

// 3. Read a flag with its code default. The default's JSON type is the flag's type.
export function signupCta() {
  const cta = flags.get("signup_cta", { label: "Create account", showTrialBadge: false });
  // Variants can have other keys than the default: read each one defensively.
  return { label: typeof cta.label === "string" ? cta.label : "Create account", badge: cta.showTrialBadge === true };
}

// 4. In components, a hook that re-renders when a flag is turned Off mid-session.
export const useFlag = createUseFlag(React, flags);

// 5. Values for custom.<name> filters.
export function onPlanKnown(plan: "free" | "pro") {
  flags.setAttributes({ plan });
}
```

- `analytics` is the product analytics instance from [Track events](./track-events.md). Without it flags work and send no `$exposure`.
- `storage` keeps the last good rules file, so a launch without network reads the same values as the last one. Without it such a launch reads code defaults.
- The client's `baseUrl` is not used: the rules file comes from `https://flags.rocapine.io/v1/flags/<app id>` (`baseUrl` in the flags options to change it).

## Wait on the splash

`flags.ready` resolves once the first fetch answers, or after `readyTimeoutMs` (default 2000 ms) with the stored file. It never rejects. Await it where the app already waits for its start-up work, before the first screen that reads a flag.

Before `ready` resolves, `get` returns the code default and sends nothing.

## When changes apply

The file in hand when `ready` resolves decides every flag for the whole session, so a screen never changes under the user. A file fetched later (on each return to the foreground, at most every 5 minutes) is stored for the next launch.

The one exception is a flag turned Off in Lens: it switches to its control variant at once, within about two minutes, and `onChange` fires. `createUseFlag` re-renders the components that read it. Turning a flag Off is the kill switch.

## Read a flag

`flags.get(key, default)` returns the variant's value for this install. It returns `default` when:

| | |
|---|---|
| There is no rules file yet | `$exposure` with `reason: no_rules` |
| The flag is not in the file (a draft, an archived flag, a typo) | `$exposure` with `reason: unknown_flag` |
| The value's JSON type differs from `default`'s (object, array, string, number, boolean) | No `$exposure`; a `flag_type_mismatch` diagnostic |

Each variant's value is any JSON, and variants need not share a shape with the control variant. Read keys defensively: a key can be missing or have another type in one variant.

Never put a secret in a variant: the rules file is public to anyone who knows the app id.

## Who gets which variant

The unit is the install's `roca_id`. A user's bucket is `murmur3_32("<salt>/<roca_id>") mod 10000`, and the flag's salt never changes, so an install keeps its variant across launches, and raising a share only moves users out of the control variant.

Audiences are checked in order and the first whose filters all match decides. Filters read:

| Attribute | From |
|---|---|
| `platform` | The device: `ios` or `android` |
| `app_version` | The app's version, compared as a version (`1.10.0` is above `1.9.2`) |
| `os_version` | The OS version, compared as a version |
| `country` | The region of the device locale (`fr-FR` gives `FR`) |
| `language` | The language of the device locale (`fr-FR` gives `fr`) |
| `days_since_install` | Whole days since the app was installed on this device |
| `signed_in` | Whether product analytics has a user id (`setUserId`) |
| `custom.<name>` | `flags.setAttributes({ <name>: value })` |

A filter on an attribute the device does not know does not match.

## Dev overrides

`overrides: { signup_cta: "b" }` forces a variant by its key, or a raw value, in dev builds. Overrides send no `$exposure`.

## Exposures

`$exposure` is sent once per session per flag and variant, through product analytics. Its properties are in the [Event reference](./event-reference.md#exposure-properties). The normative rules file is the [rules file schema](https://github.com/Rocapine/rocalytics-sdk/blob/main/docs/flags-rules.schema.json).
