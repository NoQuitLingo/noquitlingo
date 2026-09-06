import type { AppStateStatus } from "react-native";
import type { SyncedPreferencesSnapshot } from "@lumoralingo/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./activeWordbookSnapshot", () => ({
  refreshActiveWordbookSnapshot: vi.fn(async () => undefined),
}));
vi.mock("./persistenceScope", () => ({
  invalidateMobilePersistenceScopeCache: vi.fn(),
  refreshActiveNativePodcastSyncScopeId: vi.fn(async () => undefined),
}));
vi.mock("./sseAuthCache", () => ({
  invalidateAuthenticatedSseHeader: vi.fn(),
  warmAuthenticatedSseHeader: vi.fn(async () => undefined),
}));
vi.mock("../features/diagnostics/previewDiagnostics", () => ({
  flushPendingPreviewDiagnostics: vi.fn(async () => undefined),
}));
vi.mock("../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: vi.fn(),
}));

const account = {
  id: "production-account",
  email: "reader@example.com",
  backendBaseUrl: "https://api.example.com",
  status: "active",
};

function snapshot(explanationLocale: "en-US" | "zh-CN", revision: number) {
  return {
    revision,
    preferences: { explanationLocale },
    field_updated_at: {},
    updated_at: null,
    schema_version: 1,
  } as SyncedPreferencesSnapshot;
}

async function settle() {
  for (let index = 0; index < 50; index += 1) {
    await Promise.resolve();
  }
}

async function createRuntime() {
  const { AppState } = await import("react-native");
  const { preferencesApi } = await import("@lumoralingo/api");
  const { ACCOUNT_REGISTRY_STORAGE_KEY, buildSyncedPreferencesStorageKey } =
    await import("@lumoralingo/shared");
  const { useSettingsStore } = await import("@lumoralingo/store");
  const { mobileStorageAsync } = await import("./mmkvStorage");
  const { initializePlatformAdapters, applySyncedPreferencesToSettingsStore } =
    await import("./platform-init");
  const listeners = new Set<(state: AppStateStatus) => void>();
  const subscribe = vi
    .spyOn(AppState, "addEventListener")
    .mockImplementation((_event, listener) => {
      listeners.add(listener);
      return { remove: () => listeners.delete(listener) };
    });
  await mobileStorageAsync.setItem(
    ACCOUNT_REGISTRY_STORAGE_KEY,
    JSON.stringify({
      version: 1,
      activeAccountId: account.id,
      accounts: [account],
      tokensByAccountId: {},
      migratedLegacy: true,
    }),
  );
  const getPreferences = vi
    .spyOn(preferencesApi, "getPreferences")
    .mockResolvedValue(snapshot("en-US", 1));
  const patchPreferences = vi
    .spyOn(preferencesApi, "patchPreferences")
    .mockRejectedValue(new Error("offline"));
  useSettingsStore.setState({ explanationLocale: "en-US" });
  const pendingKey = buildSyncedPreferencesStorageKey({
    backendOrigin: account.backendBaseUrl,
    userId: account.id,
    pending: true,
  });

  return {
    initialize: initializePlatformAdapters,
    store: useSettingsStore,
    apply: applySyncedPreferencesToSettingsStore,
    storage: mobileStorageAsync,
    pendingKey,
    getPreferences,
    patchPreferences,
    subscribe,
    emit: (state: AppStateStatus) => {
      for (const listener of listeners) listener(state);
    },
  };
}

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("mobile account preference synchronization", () => {
  it("refreshes a desktop language change on foreground without needing screen subscribers or echoing a write", async () => {
    const runtime = await createRuntime();
    runtime.initialize();
    await settle();
    runtime.initialize();
    expect(runtime.subscribe).toHaveBeenCalledTimes(1);
    expect(runtime.getPreferences).toHaveBeenCalledTimes(1);
    expect(runtime.store.getState().explanationLocale).toBe("en-US");

    runtime.emit("background");
    await settle();
    expect(runtime.getPreferences).toHaveBeenCalledTimes(1);
    runtime.getPreferences.mockResolvedValue(snapshot("zh-CN", 2));
    runtime.emit("active");
    await settle();

    expect(runtime.getPreferences).toHaveBeenCalledTimes(2);
    expect(runtime.store.getState().explanationLocale).toBe("zh-CN");
    expect(runtime.patchPreferences).not.toHaveBeenCalled();
  });

  it("defaults legacy WordWise preferences to highlights and syncs scope changes both ways", async () => {
    const runtime = await createRuntime();
    runtime.initialize();
    await settle();
    expect(
      runtime.store.getState().readingWordWiseIncludeUnhighlightedCollocations,
    ).toBe(false);

    runtime.getPreferences.mockResolvedValue({
      ...snapshot("en-US", 2),
      preferences: { readingWordWiseIncludeUnhighlightedCollocations: true },
    });
    runtime.emit("active");
    await settle();
    expect(
      runtime.store.getState().readingWordWiseIncludeUnhighlightedCollocations,
    ).toBe(true);
    expect(runtime.patchPreferences).not.toHaveBeenCalled();

    runtime.store
      .getState()
      .setReadingWordWiseIncludeUnhighlightedCollocations(false);
    await settle();
    expect(runtime.patchPreferences).toHaveBeenCalledTimes(1);
    expect(
      JSON.parse((await runtime.storage.getItem(runtime.pendingKey))!),
    ).toEqual({
      readingWordWiseIncludeUnhighlightedCollocations: false,
    });
  });

  it("retries a failed startup read on the next foreground event", async () => {
    const runtime = await createRuntime();
    runtime.getPreferences.mockRejectedValueOnce(new Error("offline"));
    runtime.initialize();
    await settle();
    expect(runtime.store.getState().explanationLocale).toBe("en-US");

    runtime.getPreferences.mockResolvedValue(snapshot("zh-CN", 2));
    runtime.emit("active");
    await settle();

    expect(runtime.getPreferences).toHaveBeenCalledTimes(2);
    expect(runtime.store.getState().explanationLocale).toBe("zh-CN");
    expect(runtime.patchPreferences).not.toHaveBeenCalled();
  });

  it("coalesces repeated foreground events while the account read is in flight", async () => {
    const runtime = await createRuntime();
    runtime.initialize();
    await settle();
    let resolveRead!: (value: SyncedPreferencesSnapshot) => void;
    runtime.getPreferences.mockReturnValue(
      new Promise((resolve) => {
        resolveRead = resolve;
      }),
    );

    runtime.emit("active");
    runtime.emit("background");
    runtime.emit("active");
    await settle();
    expect(runtime.getPreferences).toHaveBeenCalledTimes(2);

    resolveRead(snapshot("zh-CN", 2));
    await settle();
    expect(runtime.store.getState().explanationLocale).toBe("zh-CN");
  });

  it("preserves a queued offline language choice over the remote value", async () => {
    const runtime = await createRuntime();
    runtime.initialize();
    await settle();
    runtime.store.getState().setExplanationLocale("zh-CN");
    await settle();
    expect(runtime.patchPreferences).toHaveBeenCalledTimes(1);

    runtime.emit("active");
    await settle();

    expect(runtime.getPreferences).toHaveBeenCalledTimes(2);
    expect(runtime.store.getState().explanationLocale).toBe("zh-CN");
    expect(
      JSON.parse((await runtime.storage.getItem(runtime.pendingKey))!),
    ).toEqual({ explanationLocale: "zh-CN" });
    expect(runtime.patchPreferences).toHaveBeenCalledTimes(1);
  });
});
