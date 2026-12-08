---
title: Purchases
section: sdk
order: 4
related: [onboarding-and-paywalls, event-reference, identify-users]
summary: Report every purchase exactly once with trackPurchase, from a paywall service, RevenueCat or the app's own paywall screens, so Lens and the ad networks count revenue right.
---

# Purchases

Every purchase is reported once, with `rocalytics.trackPurchase`. Rocalytics stores it, forwards the conversion to the ad networks, and Lens counts it.

```ts
await rocalytics.trackPurchase({
  isTrial: false,
  value: 59.99, // the price charged: 0 for a free trial
  currency: "EUR", // ISO 4217
  originalTransactionIdentifier: transaction.originalTransactionIdentifier,
  product, // the purchase SDK's product object, forwarded whole
  transaction, // the purchase SDK's transaction object, forwarded whole
});
```

| Parameter | |
|---|---|
| `isTrial` | `true` when the purchase starts a free trial. |
| `value` | The price charged. `0` for a free trial. |
| `currency` | The ISO 4217 code of `value`. Never guess it: a purchase without its currency is better reported as an error than sent with a wrong one. |
| `originalTransactionIdentifier` | The store's original transaction id. Required: it links renewals to the first purchase and deduplicates the event. |
| `productId` | The store product id. Defaults to `product.productIdentifier`. |
| `product`, `transaction` | The purchase SDK's own objects, as they are. |
| `redemptionResult` | The result of a web checkout redemption, for a purchase made outside the store. |
| `purchaseType` | `"upsell"` for a purchase by an existing customer that is revenue but not a new subscription. Omit it for every other purchase. |

## Exactly once

- **One place.** If the app already has one function every purchase goes through, call `trackPurchase` inside it, and route every purchase stack into it. Never add a second call beside it.
- **Deduplicated per transaction.** The event's id is built from `originalTransactionIdentifier`, so the same transaction sent twice counts once. Two different ids for one purchase (a paywall service's and RevenueCat's, for example) count twice.
- **Restores are not purchases.** Never call `trackPurchase` after `restorePurchases()`.

## A paywall service

When a third-party paywall service makes the purchase, report it from the service's own "transaction complete" callback, with the product and transaction objects it hands over:

```ts
onTransactionComplete(({ product, transaction }) => {
  if (!product.currencyCode) return reportError(new Error("purchase without a currency"));
  rocalytics.trackPurchase({
    isTrial: product.hasFreeTrial ?? false,
    value: product.price,
    currency: product.currencyCode,
    originalTransactionIdentifier: transaction.originalTransactionIdentifier,
    product,
    transaction,
  }).catch(reportError);
});
```

The field names depend on the service: check its types. If the service buys through RevenueCat, report from the service's callback only, never also after the RevenueCat call: the two give different transaction ids, so the purchase would count twice.

## RevenueCat

After each successful `Purchases.purchasePackage(pkg)` or `purchaseStoreProduct(product)`:

```ts
const result = await Purchases.purchasePackage(pkg);
const p = pkg.product;
await rocalytics.trackPurchase({
  isTrial: p.introPrice?.price === 0,
  value: p.price,
  currency: p.currencyCode,
  originalTransactionIdentifier: result.transaction.transactionIdentifier,
  productId: result.productIdentifier,
  product: p,
  transaction: result.transaction,
});
```

RevenueCat exposes one transaction id, `transactionIdentifier`, which is sent as `originalTransactionIdentifier`. Skip `userCancelled` errors.

## A paywall screen of the app's own

A paywall screen that buys through RevenueCat itself does two things with the same transaction id: it reports the purchase as above, and it closes the paywall presentation with that id, so the paywall tracker can join the presentation to its revenue. See [Onboarding and paywalls](./onboarding-and-paywalls.md#paywalls).

## Purchases, conversions and revenue

- `trackPurchase` sends a `purchase` event. The paywall tracker never sends a price: a presentation's revenue is joined from store transactions on its transaction id.
- The ad networks get the conversion from Rocalytics. When the app also sends the conversion to an ad network itself, give it the same id Rocalytics uses, so the network deduplicates the two:

```ts
const eventId = getEventId("purchase", { original_transaction_identifier: originalTransactionIdentifier });
```

`getEventId` is exported by `@rocapine/rocalytics-sdk/client`. It returns `undefined` when there is no transaction id.

## When a call fails

`trackPurchase` rejects with a `RocalyticsHttpError` (which carries the HTTP `status`) when Rocalytics answers with an error. Catch it and pass it to the app's error reporter: tracking code must never break a purchase.
