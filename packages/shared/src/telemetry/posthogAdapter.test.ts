import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AnalyticsConsent, type AnalyticsContext } from "./consent";
import { getUsageAnalyticsDataExample } from "./dataExample";
import {
  ANALYTICS_LIMITS,
  type AnalyticsStorage,
  type AnalyticsMilestone,
} from "./contracts";
import {
  createPostHogAdapter,
  type AnalyticsAdapterOptions,
} from "./posthogAdapter";

const id = (n: number) =>
  `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const destination = {
  host: "https://us.i.posthog.com",
  token: `phc_${"t".repeat(32)}`,
};
const metadata = {
  platform: "web",
  environment: "staging",
  release: "test.1",
} as const;
const milestone: AnalyticsMilestone = {
  event: "reading_opened",
  feature: "reading",
  visitId: id(1),
  attemptId: id(2),
};
const context: AnalyticsContext = {
  mode: "cloud",
  backend: "https://service.test/api",
  account: "private-account-123",
  synthetic: false,
  isCurrent: () => true,
  destination,
  metadata,
};

function storage() {
  const values = new Map<string, string>();
  const adapter: AnalyticsStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
  return { values, adapter };
}
function setup(overrides: Partial<AnalyticsAdapterOptions> = {}) {
  const disk = storage();
  const transport = vi.fn<typeof fetch>(
    async () => new Response(null, { status: 204 }),
  );
  let allowed = true;
  const options: AnalyticsAdapterOptions = {
    destination,
    metadata,
    scope: "a".repeat(64),
    distinctId: `ph1_${"b".repeat(64)}`,
    grantId: id(3),
    grantedAt: Date.now(),
    storage: disk.adapter,
    transport,
    allowed: () => allowed,
    ...overrides,
  };
  const client = createPostHogAdapter(options)!;
  return {
    client,
    options,
    disk,
    transport,
    deny: () => {
      allowed = false;
    },
  };
}
const queued = (values: Map<string, string>) => {
  const entry = [...values].find(([key]) => key.includes(":queue:"));
  return entry ? JSON.parse(entry[1]).queue : [];
};

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-05T12:00:00Z"));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("actual pinned PostHog Core adapter", () => {
  it("has no constructor traffic and serializes only the explicit whole-message allowlist", async () => {
    const h = setup();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.transport).not.toHaveBeenCalled();
    expect(
      h.client.capture({
        ...milestone,
        email: "private@example.test",
        $set: { secret: "no" },
        url: "https://private.test",
      } as AnalyticsMilestone),
    ).toBe(true);
    const saved = queued(h.disk.values)[0].message;
    await h.client.flush();
    expect(h.transport).toHaveBeenCalledTimes(1);
    const [url, request] = h.transport.mock.calls[0];
    expect(url).toBe("https://us.i.posthog.com/batch/");
    expect(request).toMatchObject({
      credentials: "omit",
      redirect: "error",
      referrerPolicy: "no-referrer",
      headers: { "Content-Type": "application/json" },
    });
    const body = JSON.parse(request!.body as string);
    expect(Object.keys(body).sort()).toEqual(["api_key", "batch", "sent_at"]);
    const example = getUsageAnalyticsDataExample();
    expect(Object.keys(example)).toEqual(Object.keys(body.batch[0]));
    expect(Object.keys(example.properties)).toEqual(
      Object.keys(body.batch[0].properties),
    );
    for (const key of [
      "definition_version",
      "$geoip_disable",
      "$process_person_profile",
      "$lib",
      "$lib_version",
    ] as const) {
      expect(example.properties[key]).toEqual(body.batch[0].properties[key]);
    }
    expect(JSON.stringify(example)).not.toContain("api_key");
    expect(body.batch).toEqual([
      {
        distinct_id: `ph1_${"b".repeat(64)}`,
        event: "reading_opened",
        timestamp: new Date().toISOString(),
        uuid: saved.uuid,
        properties: {
          feature: "reading",
          visit_id: id(1),
          attempt_id: id(2),
          platform: "web",
          environment: "staging",
          release: "test.1",
          definition_version: 1,
          $geoip_disable: true,
          $process_person_profile: false,
          $lib: "noquitlingo-posthog-core",
          $lib_version: "1.64.0",
        },
      },
    ]);
    expect(queued(h.disk.values)).toEqual([]);
    h.client.discard();
  });

  it("closes the capture-to-flush microtask race without any network or delayed resurrection", async () => {
    const h = setup();
    for (let i = 0; i < 20; i++)
      h.client.capture({ ...milestone, attemptId: id(100 + i) });
    h.client.discard();
    expect(h.client.capture(milestone)).toBe(false);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(h.transport).not.toHaveBeenCalled();
    expect(h.disk.values.size).toBe(0);
  });

  it("aborts in-flight work even if fetch ignores abort; late failures cannot retry or restore data", async () => {
    let reject!: (reason: unknown) => void;
    const transport = vi.fn<typeof fetch>(
      () =>
        new Promise((_resolve, fail) => {
          reject = fail;
        }),
    );
    const h = setup({ transport });
    h.client.capture(milestone);
    const pending = h.client.flush();
    await vi.advanceTimersByTimeAsync(0);
    const signal = transport.mock.calls[0][1]!.signal!;
    h.client.discard();
    expect(signal.aborted).toBe(true);
    await pending;
    reject(new Error("provider reflected credentials"));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(transport).toHaveBeenCalledTimes(1);
    expect(h.disk.values.size).toBe(0);
  });

  it("rechecks authorization before a scheduled retry", async () => {
    const transport = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 503 }),
    );
    const h = setup({ transport });
    h.client.capture(milestone);
    const pending = h.client.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(transport).toHaveBeenCalledTimes(1);
    h.deny();
    await vi.advanceTimersByTimeAsync(10_000);
    await pending;
    expect(transport).toHaveBeenCalledTimes(1);
    expect(h.client.status().active).toBe(false);
    expect(h.disk.values.size).toBe(0);
  });

  it("does not send an already serialized retry after suspension crosses queue expiry", async () => {
    const transport = vi.fn<typeof fetch>(async () => {
      throw new Error("offline");
    });
    const h = setup({ transport });
    h.client.capture(milestone);
    const pending = h.client.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(transport).toHaveBeenCalledTimes(1);
    vi.setSystemTime(Date.now() + ANALYTICS_LIMITS.maxAgeMs + 1);
    await vi.advanceTimersByTimeAsync(10_000);
    await pending;
    expect(transport).toHaveBeenCalledTimes(1);
    expect(h.client.status().dropped).toBeGreaterThan(0);
    expect(queued(h.disk.values)).toEqual([]);
    h.client.discard();
  });

  it("bounds offline queue, retries and age, preserving original UUID and timestamp on restart", async () => {
    const transport = vi.fn<typeof fetch>(async () => {
      throw new Error("offline");
    });
    const h = setup({ transport });
    for (let i = 0; i < 130; i++)
      h.client.capture({ ...milestone, attemptId: id(100 + i) });
    await vi.advanceTimersByTimeAsync(10_000);
    expect(transport).toHaveBeenCalledTimes(3);
    const q = queued(h.disk.values);
    expect(q.length).toBeLessThanOrEqual(100);
    expect(q.length).toBeGreaterThan(0);
    expect([...h.disk.values.values()][0].length).toBeLessThanOrEqual(
      ANALYTICS_LIMITS.bytes,
    );
    expect(h.client.status().dropped).toBeGreaterThanOrEqual(30);
    // Simulate process death without calling discard: disk survives, timers do not.
    // Clearing fake timers resets their clock, but restarting must not age the queue.
    const restartTime = Date.now();
    vi.clearAllTimers();
    vi.setSystemTime(restartTime);
    const restoredTransport = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 204 }),
    );
    const restored = createPostHogAdapter({
      ...h.options,
      transport: restoredTransport,
    })!;
    await restored.flush();
    const first = JSON.parse(restoredTransport.mock.calls[0][1]!.body as string)
      .batch[0];
    expect(first.uuid).toBe(q[0].message.uuid);
    expect(first.timestamp).toBe(q[0].message.timestamp);
    restored.capture(milestone);
    vi.setSystemTime(Date.now() + ANALYTICS_LIMITS.maxAgeMs + 1);
    const sent = restoredTransport.mock.calls.length;
    await restored.flush();
    expect(restoredTransport).toHaveBeenCalledTimes(sent);
    expect(queued(h.disk.values)).toEqual([]);
    restored.discard();
  });

  it("rejects foreign grants and strips restored forbidden context before transmitting", async () => {
    const h = setup();
    h.client.capture(milestone);
    const [key, raw] = [...h.disk.values][0];
    const parsed = JSON.parse(raw);
    parsed.queue[0].message.properties.$current_url = "private://content";
    parsed.queue[0].message.$set = { email: "private@example.test" };
    h.disk.values.set(key, JSON.stringify(parsed));
    await h.client.flush();
    expect(h.transport.mock.calls[0][1]!.body).not.toContain("private");
    h.client.capture(milestone);
    const foreign = createPostHogAdapter({ ...h.options, grantId: id(90) })!;
    await foreign.flush();
    expect(h.transport).toHaveBeenCalledTimes(1);
    expect(foreign.status().active).toBe(false);
    expect(queued(h.disk.values)).toHaveLength(1);
    h.client.discard();
  });
});

describe("consent authority and lazy SDK construction", () => {
  function owner() {
    const disk = storage();
    let sequence = 10;
    const transport = vi.fn<typeof fetch>(
      async () => new Response(null, { status: 204 }),
    );
    const loadAdapter = vi.fn(async () => ({ createPostHogAdapter }));
    const consent = new AnalyticsConsent({
      storage: disk.adapter,
      randomUUID: () => id(sequence++),
      transport,
      loadAdapter,
    });
    return { disk, consent, transport, loadAdapter };
  }

  it("does not load vendor code or store events before consent, including Local-Only and synthetics", async () => {
    const h = owner();
    await h.consent.enter(context);
    expect(h.consent.snapshot().decision).toBe("unset");
    expect(h.consent.capture(milestone)).toBe(false);
    await h.consent.flush();
    expect(h.loadAdapter).not.toHaveBeenCalled();
    expect(queued(h.disk.values)).toEqual([]);
    await h.consent.choose("denied");
    await h.consent.enter(context);
    expect(h.consent.snapshot().decision).toBe("denied");
    for (const deniedContext of [
      { ...context, mode: "local-only" as const },
      { ...context, synthetic: true },
    ]) {
      await h.consent.enter(deniedContext);
      expect(await h.consent.choose("granted")).toBe(false);
    }
    expect(h.loadAdapter).not.toHaveBeenCalled();
    expect(h.transport).not.toHaveBeenCalled();
  });

  it("persists grant first, isolates A/B/destination, and stops old work on A→B→A", async () => {
    const h = owner();
    await h.consent.enter(context);
    expect(await h.consent.choose("granted")).toBe(true);
    h.consent.capture(milestone);
    await h.consent.enter({ ...context, account: "account-b" });
    expect(h.consent.snapshot().decision).toBe("unset");
    expect(queued(h.disk.values)).toEqual([]);
    await h.consent.enter(context);
    expect(h.consent.snapshot().collecting).toBe(true);
    await h.consent.flush();
    expect(h.transport).not.toHaveBeenCalled();
    h.consent.capture(milestone);
    await h.consent.flush();
    const firstId = JSON.parse(h.transport.mock.calls[0][1]!.body as string)
      .batch[0].distinct_id;
    expect(firstId).toMatch(/^ph1_[a-f0-9]{64}$/);
    expect(h.transport.mock.calls[0][1]!.body).not.toContain(context.account);
    await h.consent.enter({
      ...context,
      destination: { ...destination, host: "https://eu.i.posthog.com" },
    });
    expect(h.consent.snapshot().decision).toBe("unset");
    await h.consent.choose("granted");
    h.consent.capture(milestone);
    await h.consent.flush();
    expect(
      JSON.parse(h.transport.mock.calls[1][1]!.body as string).batch[0]
        .distinct_id,
    ).not.toBe(firstId);
    h.consent.leave();
  });

  it("an old tab cannot delete a newer grant's queue", async () => {
    const h = owner();
    await h.consent.enter(context);
    await h.consent.choose("granted");
    h.consent.capture(milestone);
    let sequence = 100;
    const next = new AnalyticsConsent({
      storage: h.disk.adapter,
      randomUUID: () => id(sequence++),
      transport: h.transport,
      loadAdapter: h.loadAdapter,
    });
    await next.enter(context);
    await next.choose("granted");
    next.capture({ ...milestone, attemptId: id(99) });
    await h.consent.flush();
    h.consent.leave();
    expect(queued(h.disk.values)).toHaveLength(1);
    await next.flush();
    expect(h.transport).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse(h.transport.mock.calls[0][1]!.body as string).batch[0]
        .properties.attempt_id,
    ).toBe(id(99));
    next.leave();
  });

  it("latches an adapter-owned purge failure instead of restoring its surviving queue", async () => {
    const h = owner();
    await h.consent.enter(context);
    await h.consent.choose("granted");
    h.consent.capture(milestone);
    const remove = vi
      .spyOn(h.disk.adapter, "removeItem")
      .mockImplementation(() => {
        throw new Error("read-only");
      });
    h.consent.leave();
    remove.mockRestore();
    await h.consent.enter(context);
    expect(h.consent.snapshot()).toMatchObject({
      collecting: false,
      error: "storage",
    });
    await h.consent.flush();
    expect(h.transport).not.toHaveBeenCalled();
    await h.consent.choose("granted");
    await h.consent.flush();
    expect(h.transport).not.toHaveBeenCalled();
    expect(queued(h.disk.values)).toEqual([]);
    h.consent.leave();
  });

  it("fences a retired auth runtime before its owner can publish the next React context", async () => {
    const h = owner();
    let current = true;
    await h.consent.enter({ ...context, isCurrent: () => current });
    await h.consent.choose("granted");
    expect(h.consent.snapshot()).toBe(h.consent.snapshot());
    h.consent.capture(milestone);
    current = false;
    await h.consent.flush();
    expect(h.transport).not.toHaveBeenCalled();
    expect(queued(h.disk.values)).toEqual([]);
    expect(await h.consent.choose("granted")).toBe(false);
  });

  it("cannot activate a delayed vendor import after revocation", async () => {
    const disk = storage();
    let resolve!: (module: {
      createPostHogAdapter: typeof createPostHogAdapter;
    }) => void;
    const create = vi.fn(createPostHogAdapter);
    const consent = new AnalyticsConsent({
      storage: disk.adapter,
      randomUUID: () => id(3),
      loadAdapter: () =>
        new Promise((done) => {
          resolve = done;
        }),
    });
    await consent.enter(context);
    const grant = consent.choose("granted");
    expect(await consent.choose("denied")).toBe(true);
    resolve({ createPostHogAdapter: create });
    await grant;
    expect(create).not.toHaveBeenCalled();
    expect(consent.snapshot()).toMatchObject({
      decision: "denied",
      collecting: false,
    });
  });

  it("does not load native transport before grant or activate a delayed transport after logout", async () => {
    const disk = storage();
    let resolve!: (transport: typeof fetch) => void;
    const loadTransport = vi.fn(
      () =>
        new Promise<typeof fetch>((done) => {
          resolve = done;
        }),
    );
    const create = vi.fn(createPostHogAdapter);
    const consent = new AnalyticsConsent({
      storage: disk.adapter,
      randomUUID: () => id(3),
      loadAdapter: async () => ({ createPostHogAdapter: create }),
      loadTransport,
    });
    await consent.enter(context);
    expect(loadTransport).not.toHaveBeenCalled();
    const grant = consent.choose("granted");
    await Promise.resolve();
    expect(loadTransport).toHaveBeenCalledTimes(1);
    consent.leave();
    const transport = vi.fn<typeof fetch>();
    resolve(transport);
    await grant;
    expect(create).not.toHaveBeenCalled();
    expect(transport).not.toHaveBeenCalled();
    expect(consent.snapshot().collecting).toBe(false);
  });

  it("does not restore a stale grant in this runtime when revocation cannot be persisted", async () => {
    const h = owner();
    await h.consent.enter(context);
    await h.consent.choose("granted");
    const write = vi.spyOn(h.disk.adapter, "setItem").mockImplementation(() => {
      throw new Error("unwritable");
    });
    const remove = vi
      .spyOn(h.disk.adapter, "removeItem")
      .mockImplementation(() => {
        throw new Error("unwritable");
      });
    expect(await h.consent.choose("denied")).toBe(false);
    write.mockRestore();
    remove.mockRestore();
    await h.consent.enter(context);
    expect(h.consent.snapshot()).toMatchObject({
      collecting: false,
      error: "storage",
    });
    expect(h.consent.capture(milestone)).toBe(false);
    expect(await h.consent.choose("denied")).toBe(true);
    expect(h.consent.snapshot()).toMatchObject({
      decision: "denied",
      collecting: false,
      error: null,
    });
  });

  it("fails closed on persistence failure and on another tab's saved revocation", async () => {
    const h = owner();
    await h.consent.enter(context);
    const write = vi
      .spyOn(h.disk.adapter, "setItem")
      .mockImplementationOnce(() => {
        throw new Error("full");
      });
    expect(await h.consent.choose("granted")).toBe(false);
    expect(h.loadAdapter).not.toHaveBeenCalled();
    write.mockRestore();
    await h.consent.choose("granted");
    h.consent.capture(milestone);
    const [key, raw] = [...h.disk.values].find(([name]) =>
      name.includes(":consent:"),
    )!;
    h.disk.values.set(
      key,
      JSON.stringify({ ...JSON.parse(raw), decision: "denied" }),
    );
    await h.consent.synchronizeStoredDecision(key);
    expect(h.consent.snapshot().decision).toBe("denied");
    await h.consent.flush();
    expect(h.transport).not.toHaveBeenCalled();
    expect(queued(h.disk.values)).toEqual([]);
    expect(h.consent.snapshot().collecting).toBe(false);
  });
});
