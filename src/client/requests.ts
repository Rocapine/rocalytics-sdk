import type { DemandScoreSignals, IdentifyParams, OnboardingResponsePayload, OnboardingRunRequestBody } from "./types";
import type { PaywallPresentationSnapshot } from "../paywall/contract";
import type { OnboardingEventsBatch } from "../onboarding/events";

export const ROCALYTICS_API_BASE = "https://rocalytics-api.rocapine.io";
/**
 * The ingest worker (Cloudflare, rocalytics-api `ingest/`), a firewall that forwards paths unchanged:
 * `/functions/v1/track` and `/functions/v1/identify` go here, and product analytics batches to
 * `/v1/batch`. Attest, onboarding, paywall and demand score stay on `ROCALYTICS_API_BASE`.
 */
export const ROCALYTICS_INGEST_BASE = "https://in.rocapine.io";
/** The attribution worker: the install ping goes here, through Cloudflare like the ad click. */
export const ROCALYTICS_ATTRIBUTION_BASE = "https://track.rocapi.ne";

/** What every request carries: the device's roca id, the app id and the platform. The attest token is added after (`withAuthorization`). */
export interface RequestContext {
  rocaId: string;
  /** The app's bundle id or package name; sent as `unknown` when null. */
  applicationId: string | null;
  /** `Platform.OS`. */
  platform: string;
  /** Defaults to `ROCALYTICS_API_BASE`. */
  baseUrl?: string;
  /** Host of `/functions/v1/track` and `/functions/v1/identify`. See `ingestUrl`. */
  ingestBaseUrl?: string;
}

/** A request, ready to hand to `fetch(url, init)`. */
export interface RocalyticsRequest {
  url: string;
  init: { method: "POST"; headers: Record<string, string>; body?: string };
}

export interface FetchResponseLike {
  ok: boolean;
  status: number;
  json(): Promise<unknown>;
}

/** The subset of `fetch` the client uses. */
export type FetchLike = (url: string, init: RocalyticsRequest["init"]) => Promise<FetchResponseLike>;

export function rocalyticsHeaders(context: RequestContext): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "X-Roca-ID": context.rocaId,
    "X-Application-ID": context.applicationId ?? "unknown",
    "X-Platform": context.platform,
  };
}

const post = (context: RequestContext, endpoint: string, body?: unknown): RocalyticsRequest => ({
  url: `${context.baseUrl ?? ROCALYTICS_API_BASE}/functions/v1/${endpoint}`,
  init: {
    method: "POST",
    headers: rocalyticsHeaders(context),
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  },
});

/**
 * The URL of `track` or `identify`, always `<host>/functions/v1/<name>`: the host is `ingestBaseUrl`,
 * else `baseUrl` when only that is set (a Supabase host: staging, tests), else the ingest worker.
 */
export function ingestUrl(context: Pick<RequestContext, "baseUrl" | "ingestBaseUrl">, name: "track" | "identify"): string {
  return `${context.ingestBaseUrl ?? context.baseUrl ?? ROCALYTICS_INGEST_BASE}/functions/v1/${name}`;
}

const ingestPost = (context: RequestContext, name: "track" | "identify", body: unknown): RocalyticsRequest => ({
  url: ingestUrl(context, name),
  init: { method: "POST", headers: rocalyticsHeaders(context), body: JSON.stringify(body) },
});

/**
 * The attribution worker's `/install`: no body, only the identity headers. It
 * lets the worker see the install's IP on the same network path and IP family
 * as the ad click, which the API above (IPv4 only) cannot.
 */
export function buildInstallPingRequest(context: RequestContext, attributionBaseUrl: string = ROCALYTICS_ATTRIBUTION_BASE): RocalyticsRequest {
  return { url: `${attributionBaseUrl}/install`, init: { method: "POST", headers: rocalyticsHeaders(context) } };
}

/** `/identify`. The payload is sent as given: drop null identifiers first (the client does). */
export function buildIdentifyRequest(context: RequestContext, payload: Partial<IdentifyParams>): RocalyticsRequest {
  return ingestPost(context, "identify", payload);
}

export interface TrackRequestInput {
  name: string;
  properties: Record<string, unknown>;
  deviceContext: Record<string, unknown> | null;
  /** Defaults to `${rocaId}-${name}`. */
  deduplicationId?: string;
  /** A custom event is not stored as an analytics event: the API passes it on to drive automations. */
  customEvent?: boolean;
}

/** `/track`. */
export function buildTrackRequest(context: RequestContext, input: TrackRequestInput): RocalyticsRequest {
  return ingestPost(context, "track", {
    name: input.name,
    deduplication_id: input.deduplicationId ?? `${context.rocaId}-${input.name}`,
    properties: input.properties,
    device_context: input.deviceContext,
    ...(input.customEvent ? { custom_event: true } : {}),
  });
}

/**
 * `POST <ingest>/v2/onboarding`: a run as typed events (docs/onboarding-events.schema.json),
 * for a run the Studio served under API version 2 or 2_dual. On `ingestBaseUrl`, else the
 * ingest worker: never on a `baseUrl` set alone, a Supabase host, which has no such route.
 * Only `Content-Type`: the identity is in the body, and the ingest's CORS allows no other
 * header, so a web build's preflight would fail on the `X-Roca-*` ones.
 */
export function buildOnboardingEventsRequest(context: Pick<RequestContext, "ingestBaseUrl">, batch: OnboardingEventsBatch): RocalyticsRequest {
  return {
    url: `${context.ingestBaseUrl ?? ROCALYTICS_INGEST_BASE}/v2/onboarding`,
    init: { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(batch) },
  };
}

/** `/onboarding-response`: a pre-v1 payload, or a run body (`toOnboardingRunBody`). */
export function buildOnboardingResponseRequest(context: RequestContext, payload: OnboardingResponsePayload | OnboardingRunRequestBody): RocalyticsRequest {
  return post(context, "onboarding-response", payload);
}

/** `/demand-score`. The body is optional server-side, so none is sent without signals. */
export function buildDemandScoreRequest(context: RequestContext, signals?: DemandScoreSignals): RocalyticsRequest {
  return post(context, "demand-score", signals && Object.keys(signals).length > 0 ? signals : undefined);
}

/** A copy of `request` with `Authorization: Bearer <token>`; `request` itself when `token` is null. */
export function withAuthorization(request: RocalyticsRequest, token: string | null): RocalyticsRequest {
  if (token === null) return request;
  return { url: request.url, init: { ...request.init, headers: { ...request.init.headers, Authorization: `Bearer ${token}` } } };
}

/**
 * Sends a request and resolves its response, or rejects with a `RocalyticsHttpError`,
 * `[ROCALYTICS] <endpoint> failed: <status>` (plus ` (<detail>)` when given),
 * when the status is not 2xx.
 */
export async function sendRocalyticsRequest(
  fetch: FetchLike,
  request: RocalyticsRequest,
  endpoint: string,
  detail?: string,
): Promise<FetchResponseLike> {
  const response = await fetch(request.url, request.init);
  if (!response.ok) {
    const body = (await response.json().catch(() => undefined)) as { error?: unknown } | undefined;
    const error = typeof body?.error === "string" ? body.error : undefined;
    throw new RocalyticsHttpError(`[ROCALYTICS] ${endpoint} failed: ${response.status}${detail ? ` (${detail})` : ""}`, response.status, error);
  }
  return response;
}

/** A non-2xx answer from rocalytics-api: its status, and the body's `error` when it has one. */
export class RocalyticsHttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly error: string | undefined,
  ) {
    super(message);
    this.name = "RocalyticsHttpError";
  }
}

/**
 * The cross-network event id for an event, or `undefined` when its properties
 * carry no transaction identifier: `${name}-${originalTransactionIdentifier}`.
 *
 * Use it as the `event_id` (Meta CAPI or Pixel, TikTok Events API) or
 * `callback_id` (Adjust S2S) when the app also fires the conversion to those
 * networks itself. Rocalytics derives the same id when it forwards the event,
 * so the network deduplicates the two.
 */
export function getEventId(name: string, properties?: Record<string, unknown> | null): string | undefined {
  if (!properties) return undefined;
  const txId =
    (properties.original_transaction_identifier as string | undefined) ??
    (properties.originalTransactionIdentifier as string | undefined) ??
    (properties.transaction as { originalTransactionIdentifier?: string } | undefined)?.originalTransactionIdentifier;
  if (!txId) return undefined;
  return `${name}-${txId}`;
}

/** `/paywall-presentations` (I3): the body is the bare snapshot; identity is in the headers `post` sets. */
export function buildPaywallPresentationRequest(context: RequestContext, snapshot: PaywallPresentationSnapshot): RocalyticsRequest {
  return post(context, "paywall-presentations", snapshot);
}
