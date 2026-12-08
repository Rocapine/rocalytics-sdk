---
title: Identify users
section: sdk
order: 2
related: [install, track-events, event-reference]
summary: How the SDK names a device and a user, and where to call identify, setUserId and reset so Lens can follow one person across devices and reinstalls.
---

# Identify users

Lens follows people with two ids:

| Id | What it is | Who sets it |
|---|---|---|
| `roca_id` | The device's id. Minted by the client on first launch, kept in the secure store, so it survives an app update but not a reinstall. | The SDK. |
| `user_id` | The app's own account id, when the user has an account. | The app, with `analytics.setUserId` and `rocalytics.identify`. |

In the warehouse, a user's events are grouped under the account's `user_id` when the app sent one, and under the device's `roca_id` otherwise. Sending `user_id` is what lets Lens show one person across two devices, a reinstall, or the switch from Amplitude to the SDK.

## At start-up

Nothing to do. The client identifies the device by itself, with `idfv` or `android_id` and the device locale.

If the app already sends its own, richer identify at start-up (with the language picked in the app as `locale`), turn the client's off, so the two do not race:

```ts
export const rocalytics = new RocalyticsClient({ identifyOnStart: false });
```

The app's own `identify()` must then run before anything else is sent: an onboarding run sent for a device that was never identified is refused until it is.

## When the app learns an identifier

Call both, wherever the app learns its account id: after sign-in, after account creation, after `Purchases.logIn()`.

```ts
await rocalytics.identify({ user_id: userId, revenue_cat_id: await Purchases.getAppUserID() });
analytics.setUserId(userId);
```

`rocalytics.identify` attaches identifiers to the device's identity row. Null and undefined values are dropped, so pass what you have and never invent one. It accepts:

| Key | |
|---|---|
| `user_id` | The app's account id. |
| `revenue_cat_id` | RevenueCat's app user id. |
| `qonversion_id` | Qonversion's user id. |
| `adjust_id` | Adjust's device id (`adid`). |
| `adjust_attribution` | The attribution object the Adjust SDK reports. |
| `email` | The account's email. Kept on the identity only: never put it in event properties. |
| `amplitude_device_id` | Amplitude's device id, while the app still sends to Amplitude. |
| `idfa` | Apple's advertising id, after App Tracking Transparency consent. |
| `idfv` | Apple's vendor id. The client sends it at start-up. |
| `android_id` | The Android id. The client sends it at start-up. |
| `gaid` | Google's advertising id. |
| `customerio_id` | Customer.io's id. |
| `segment_id` | Segment's id. |
| `locale` | The BCP 47 tag of the language the app is shown in. |

`analytics.setUserId` attaches `user_id` to every product event tracked after it, and is kept across restarts when product analytics has a `storage`.

## User properties

Properties of the person rather than of one event (their plan, their level, a setting) go through `analytics.identify`. It is queued as a `$identify` event carrying them as `user_properties`:

```ts
analytics.identify({ plan: "pro", level: "beginner" });
```

No personal data here either: no names, emails, phone numbers or free text.

## On logout

```ts
analytics.reset();
```

`reset` clears the user id and starts a new session, so the next person on the device is not counted as the previous one. The roca id stays: it names the device, not the person.

## A purchase made on the web

When a user who paid on the web opens the app, the web checkout has already created a roca id for them. Switch the device to it, so the web purchase and the app's events are one user:

```ts
await rocalytics.adoptRocaId(webRocaId);
```

Every later call, and every later launch, uses the adopted id; events already sent stay under the previous one. An id that is not a UUID is ignored and reported as `invalid-roca-id`.
