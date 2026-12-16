import { describe, expect, it } from "vitest";
import {
  buildIdentifyRequest,
  buildTrackRequest,
  ingestUrl,
  ROCALYTICS_INGEST_BASE,
} from "../src/client/requests";

const ctx = { rocaId: "r", applicationId: "com.example.app", platform: "ios" };

describe("ingestUrl: where track and identify go", () => {
  it("defaults to the ingest worker, same paths as Supabase", () => {
    expect(ROCALYTICS_INGEST_BASE).toBe("https://in.rocapine.io");
    expect(ingestUrl({}, "track")).toBe(
      "https://in.rocapine.io/functions/v1/track",
    );
    expect(buildIdentifyRequest(ctx, {}).url).toBe(
      "https://in.rocapine.io/functions/v1/identify",
    );
    expect(
      buildTrackRequest(ctx, {
        name: "install",
        properties: {},
        deviceContext: null,
      }).url,
    ).toBe("https://in.rocapine.io/functions/v1/track");
  });

  it("keeps the Supabase path shape when only baseUrl is set (staging, tests)", () => {
    expect(
      ingestUrl({ baseUrl: "https://staging.supabase.co" }, "identify"),
    ).toBe("https://staging.supabase.co/functions/v1/identify");
  });

  it("uses ingestBaseUrl when set, whatever baseUrl is", () => {
    expect(
      ingestUrl(
        {
          baseUrl: "https://staging.supabase.co",
          ingestBaseUrl: "https://in.example.dev",
        },
        "track",
      ),
    ).toBe("https://in.example.dev/functions/v1/track");
  });
});
