import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { RocalyticsClient } from "../src/client";
import { createAnalytics } from "../src/analytics";
import { RocalyticsFlags } from "../src/flags";
import { FakeSecureStore, IOS, ROCA_ID, fakeModules, recordingFetch, stubIntl } from "./client.fakes";
import { MemorySink } from "./fakes";

// The client is the host feature flags run on: flagContext gives the device facts and resolves
// with the roca id, before identify and install answer.

let restoreIntl: () => void;
beforeEach(() => {
  restoreIntl = stubIntl(IOS);
});
afterEach(() => restoreIntl());

describe("client.flagContext", () => {
  it("gives the device facts once the roca id is known", async () => {
    const http = recordingFetch();
    const client = new RocalyticsClient({ modules: fakeModules(IOS, new FakeSecureStore()), fetch: http.fetch, installPing: false });
    const context = await client.flagContext();
    expect(client.rocaId).toBe(ROCA_ID);
    expect(context).toEqual({
      appId: IOS.applicationId,
      platform: "ios",
      appVersion: IOS.nativeApplicationVersion,
      osVersion: IOS.osVersion,
      locale: IOS.locale,
      installTime: Date.parse(IOS.installTime),
    });
    await client.ready;
  });

  it("does not wait for identify to answer", async () => {
    let answer!: () => void;
    const blocked = new Promise<void>((r) => (answer = r));
    const client = new RocalyticsClient({
      modules: fakeModules(IOS, new FakeSecureStore()),
      fetch: async () => {
        await blocked;
        return { ok: true, status: 200, json: async () => ({}), text: async () => "{}" } as never;
      },
      installPing: false,
    });
    expect((await client.flagContext())?.appId).toBe(IOS.applicationId);
    answer();
    await client.ready;
  });

  it("is null when the client is inert", async () => {
    const client = new RocalyticsClient({ modules: null, onDiagnostic: () => {} });
    expect(await client.flagContext()).toBeNull();
  });

  it("runs RocalyticsFlags end to end with product analytics carrying $exposure", async () => {
    const http = recordingFetch();
    const client = new RocalyticsClient({ modules: fakeModules(IOS, new FakeSecureStore()), fetch: http.fetch, installPing: false });
    const sink = new MemorySink();
    const analytics = createAnalytics({ appId: IOS.applicationId!, platform: "ios", sink, rocaId: () => client.rocaId, flushAt: 1 });
    const file = { schema: 1, app_id: IOS.applicationId, revision: 9, published_at: "2026-01-10T08:00:00Z", flags: { f: { state: "off", flag_revision: 2, salt: "f", control: "control", variants: { control: "c", b: "b" }, audiences: [{ id: "everyone", filters: [], split: [["b", 10000], ["control", 0]] }] } } };
    const flags = new RocalyticsFlags(client, {
      analytics,
      fetch: async () => ({ status: 200, headers: { get: () => '"9"' }, text: async () => JSON.stringify(file) }),
      onDiagnostic: () => {},
    });
    await flags.ready;
    expect(flags.get("f", "default")).toBe("c");
    await analytics.flush();
    const events = (sink.received as { events: { name: string; properties: Record<string, unknown> }[] }[]).flatMap((b) => b.events);
    expect(events.find((e) => e.name === "$exposure")?.properties).toEqual({ flag: "f", variant: "control", reason: "flag_off", audience: null, flag_revision: 2, rules_revision: 9 });
    analytics.dispose();
    flags.dispose();
    await client.ready;
  });
});
