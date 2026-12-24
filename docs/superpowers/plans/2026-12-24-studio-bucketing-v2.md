# Studio split fields on the onboarding and paywall trackers Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: use superpowers:subagent-driven-development or superpowers:executing-plans, task by task. Steps use checkbox (`- [ ]`) syntax.

**Status:** tasks 1 to 4 built, 2026-12-24. Not published: the ingest must accept contract v1.2 first.

**Goal:** A paywall presentation and an onboarding run can say which Onboarding Studio split, revision and assignment they were served from.

**Scope:** this plan adds the inputs, and puts the split on paywall presentations. What the onboarding tracker does with `apiVersion` (its v2 events and where they go) is a separate plan. The two touch `src/onboarding/input.ts`, so this one merges first.

## Global Constraints

- A client that passes none of the new fields sends the same bytes as 0.15.0, for both trackers.
- The paywall schema is closed (`additionalProperties: false`), so **the ingest must accept the fields before a client sends them**: the `rocalytics-api` change deploys first.
- `src/paywall/contract.ts` and `docs/paywall-presentation.types.ts` stay identical except for the import line.
- `schema_version` stays 1. The change is additive, like v1.1.

## The fields

| Input | On the wire | Values |
|---|---|---|
| `splitId` | `split_id` | uuid, at most 128 characters |
| `splitRevision` | `split_revision` | integer, 1 or more |
| `assignment` | `assignment` | `split`, `single`, `no_id` |
| `apiVersion` (onboarding only) | not sent by this plan | `"1"`, `"2_dual"`, `"2"` |

`split` requires `splitId` and `splitRevision`. `single` and `no_id` may carry them. The two go together, and only with an `assignment`.

A bad value drops the split fields with a warning and keeps the snapshot. Losing a purchase record over an analytics label would be worse.

## Task 1: Paywall contract v1.2

**Files:** `docs/paywall-presentation.schema.json`, `.types.ts`, `.examples.ts`, `docs/paywall-presentation-contract.md`, `src/paywall/contract.ts`, `test/paywall-schema-types.generated.ts`, new `test/paywall.v1-2.test.ts`.

- [x] Optional `paywall.split_id`, `paywall.split_revision`, `paywall.assignment`.
- [x] Contract: section "Changes in v1.2", a row per field in section 3, and a new decision: **the split is fixed when the presentation starts**, like the rest of `paywall`.
- [x] Contract: only `assignment: "split"` counts as an exposure, dated by `shown_at`.
- [x] Every v1 and v1.1 example still validates.

## Task 2: Paywall tracker

**Files:** `src/paywall/observer.ts`, `src/paywall/state.ts`, `test/paywall.state.test.ts`, `test/paywall-observer.typetest.ts`.

- [x] `PaywallPresentationInfo` gains the three optional fields. `react-native-onboarding` copies this type word for word, so its wording is final here.
- [x] `createState` adds the keys only when set, after the existing ones, because key order is the wire order.
- [x] The persisted state keeps them, so a presentation restored after a relaunch sends the same values.
- [x] They are ignored for the `external` and `native` providers, with a warning.

## Task 3: Onboarding input

**Files:** `src/onboarding/input.ts`, `src/onboarding/persisted.ts`, `test/studio-variant-key.test.ts` or a new test beside it.

- [x] `StudioInput` accepts `splitId`, `splitRevision`, `assignment`, `apiVersion`, all optional and nullable, so a host can pass the onboarding metadata as it is.
- [x] They are checked and kept in the run's state, so a relaunch keeps them.
- [x] **They are not put in the run snapshot.** Its schema is closed and the current endpoint would refuse them. The v2 events carry them.
- [x] Setting them doesn't make a run Studio-served, and never affects the run's identity or resume.
- [x] Test: a run started with all four sends the same bytes as without.

## Task 4: Docs and release

- [x] `README.md`, changelog.
- [ ] `docs/site/` guides: once `react-native-onboarding` serves the four fields, so the guide never names metadata an app can't read.
- [x] Tests: `npm test`, `npm run check:exports`, the build.
- [ ] Minor version, published only after the ingest accepts the fields in production.

## Not here

The v2 onboarding events and their schema, `2_dual`, the flags code. `src/flags/murmur3.ts` and `test/vectors/flags-vectors.json` don't change: the Studio server tests its own draw against those vectors.
