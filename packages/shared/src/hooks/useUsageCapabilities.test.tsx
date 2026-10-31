import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService, usageApi, type UsageSnapshot } from "@lumoralingo/api";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import {
  UsageCapabilitiesProvider,
  useUsageCapabilities,
} from "./useUsageCapabilities";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

function snapshot(overrides: Partial<UsageSnapshot> = {}): UsageSnapshot {
  return {
    enforcement: "hosted",
    policy_id: "free",
    policy_version: "v1",
    configuration_version: "fixture-v1",
    server_time: "2026-10-30T12:00:00Z",
    email_verified: true,
    company_funded_ai_available: true,
    monetization_enabled: false,
    available_actions: ["wait"],
    shared_budget: { state: "available", pending_remote_work: false },
    concurrency: {
      active_operations: 0,
      active_attempts: 0,
      active_voice_sessions: 0,
      queued_jobs: 0,
      max_active_operations: 2,
      max_active_attempts: 2,
      max_active_voice_sessions: 1,
      max_queued_jobs: 2,
    },
    features: [
      { id: "text_ai", enabled: true, available: true },
      { id: "image_generation", enabled: false, available: false },
    ],
    ...overrides,
  };
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
let renderer: ReactTestRenderer | undefined;
let cache: ClientReadCache;
let latest!: ReturnType<typeof useUsageCapabilities>;
function Probe() {
  latest = useUsageCapabilities();
  return null;
}
async function mount() {
  await act(async () => {
    renderer = create(
      <UsageCapabilitiesProvider cache={cache}>
        <Probe />
      </UsageCapabilitiesProvider>,
    );
  });
}
beforeEach(() => {
  vi.useFakeTimers();
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("account:A");
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("account-owned usage capabilities", () => {
  it("fails closed while loading or unavailable, and honors the disabled feature default", async () => {
    const pending = deferred<UsageSnapshot>();
    vi.spyOn(usageApi, "getSnapshot")
      .mockReturnValueOnce(pending.promise)
      .mockRejectedValue(new Error("offline"));
    await mount();
    expect(latest.status).toBe("loading");
    expect(latest.canGenerate("text_ai")).toBe(false);
    await act(async () => pending.resolve(snapshot()));
    expect(latest.canGenerate("text_ai")).toBe(true);
    expect(latest.isEnabled("image_generation")).toBe(false);
    expect(latest.canGenerate("image_generation")).toBe(false);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(latest.status).toBe("error");
    expect(latest.canGenerate("text_ai")).toBe(false);
  });

  it("observes operator configuration changes without automatically resuming rejected work", async () => {
    const api = vi.spyOn(usageApi, "getSnapshot").mockResolvedValue(snapshot());
    let tokenChanged!: (token: string | null) => void;
    vi.spyOn(authService, "subscribeAccessToken").mockImplementation(
      (listener) => {
        tokenChanged = listener;
        return () => {};
      },
    );
    await mount();
    await act(async () =>
      latest.reportFailure("text_ai", { code: "usage.quota_exhausted" }),
    );
    expect(latest.canGenerate("text_ai")).toBe(false);
    api.mockResolvedValue(
      snapshot({
        configuration_version: "fixture-v2",
        features: [
          { id: "text_ai", enabled: true, available: true },
          { id: "image_generation", enabled: true, available: true },
        ],
      }),
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(30_000);
    });
    expect(latest.snapshot?.configuration_version).toBe("fixture-v2");
    expect(latest.canGenerate("image_generation")).toBe(true);
    expect(latest.canGenerate("text_ai")).toBe(false);
    await act(async () => tokenChanged("renewed-synthetic-bearer"));
    expect(latest.canGenerate("text_ai")).toBe(false);
    await act(async () => latest.refresh());
    expect(latest.canGenerate("text_ai")).toBe(true);
  });

  it("fences delayed responses and callbacks across A → B → A", async () => {
    const first = deferred<UsageSnapshot>();
    const second = deferred<UsageSnapshot>();
    const third = deferred<UsageSnapshot>();
    vi.spyOn(usageApi, "getSnapshot")
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise)
      .mockReturnValueOnce(third.promise);
    await mount();
    const retiredFailure = latest.reportFailure;
    await act(async () => cache.setScope("account:B"));
    await act(async () => cache.setScope("account:A"));
    await act(async () => {
      first.resolve(snapshot());
      second.resolve(snapshot());
    });
    expect(latest.snapshot).toBeNull();
    await act(async () =>
      third.resolve(snapshot({ configuration_version: "new-A" })),
    );
    await act(async () =>
      retiredFailure("text_ai", { code: "usage.quota_exhausted" }),
    );
    expect(latest.snapshot?.configuration_version).toBe("new-A");
    expect(latest.canGenerate("text_ai")).toBe(true);
  });

  it("preserves self-hosted generation and ignores a response from a retired auth runtime", async () => {
    let runtime = 0;
    vi.spyOn(authService, "captureRuntimeGuard").mockImplementation(() => {
      const owner = runtime;
      return () => runtime === owner;
    });
    const api = vi
      .spyOn(usageApi, "getSnapshot")
      .mockResolvedValue(
        snapshot({ enforcement: "self_hosted", features: [] }),
      );
    await mount();
    expect(latest.canGenerate("ocr")).toBe(true);
    expect(latest.isEnabled("paid_speech")).toBe(true);
    const pending = deferred<UsageSnapshot>();
    api.mockReturnValue(pending.promise);
    await act(async () => {
      latest.refresh();
    });
    runtime += 1;
    await act(async () => pending.resolve(snapshot()));
    expect(latest.snapshot).toBeNull();
    expect(latest.canGenerate("text_ai")).toBe(false);
  });
});
