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
