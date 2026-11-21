import type { AppStateStatus } from "react-native";
import type { SyncedPreferencesSnapshot } from "@lumoralingo/api";
import type { ClientReadCache } from "@lumoralingo/shared/client-cache";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Transform the real adapter/SQL graph during collection, not within a
// preference assertion's deadline. Each scenario still resets module state.
import "./platform-init";
import "../test/localDataFixture";

const root = vi.hoisted(() => ({
  cache: null as ClientReadCache | null,
  flushDiagnostics: vi.fn(async () => undefined),
}));
vi.mock("./mobileClientCache", () => ({
  getMobileClientCache: () => root.cache,
}));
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
  flushPendingPreviewDiagnostics: root.flushDiagnostics,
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
const cleanup: Array<() => void> = [];
const snapshot = (
  explanationLocale: "en-US" | "zh-CN",
  revision: number,
): SyncedPreferencesSnapshot => ({
  revision,
  preferences: { explanationLocale, betaFeaturesEnabled: false },
  field_updated_at: {},
  updated_at: null,
  schema_version: 1,
});

async function createRuntime() {
  // All adapters belong to this module lifetime, including the global business
  // owner used by root hooks. Native storage/Media3 are not opened by this test.
  const { AppState } = await import("react-native");
  const { authService, preferencesApi } = await import("@lumoralingo/api");
  const { ACCOUNT_REGISTRY_STORAGE_KEY, buildSyncedPreferencesStorageKey } =
    await import("@lumoralingo/shared");
  const { ClientReadCache, createMemoryCacheStorage, createCacheScope } =
    await import("@lumoralingo/shared/client-cache");
  const { useSettingsStore, useAuthStore, waitForSettingsStoreHydration } =
    await import("@lumoralingo/store");
  const { mobileStorageAsync, mobileMMKV } = await import("./mmkvStorage");
  const { createMobileLocalFixture } = await import("../test/localDataFixture");
  const {
    initializePlatformAdapters,
    applySyncedPreferencesToSettingsStore,
    hydrateMobilePreferencesFromCache,
    waitForMobilePreferenceLocalWrites,
  } = await import("./platform-init");
  mobileMMKV.clearAll();
  const scope = createCacheScope(account.backendBaseUrl, account.id);
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(scope);
  root.cache = cache;
  const local = await createMobileLocalFixture(cache);
  cleanup.push(
    () => cache.dispose(),
    () => local.dispose(),
  );
  authService.setSessionScope(scope);
  useAuthStore.getState()._bindSession(scope);
  useAuthStore.setState({
    user: {
      id: account.id,
      email: account.email,
      role: "user",
      is_active: true,
      username: null,
      avatar_url: null,
      created_at: "2026-01-01T00:00:00Z",
    },
    retainedLocalAccess: true,
    isLoading: false,
    isInitialized: true,
  });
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
  useSettingsStore.setState({
    explanationLocale: "en-US",
    readingWordWiseIncludeUnhighlightedCollocations: false,
  });
  const pendingKey = buildSyncedPreferencesStorageKey({
    backendOrigin: account.backendBaseUrl,
    userId: account.id,
    pending: true,
  });
  return {
    initialize: async () => {
      initializePlatformAdapters();
      await waitForSettingsStoreHydration();
      // This is the final real initialization phase, not a microtask count.
      await vi.waitFor(() =>
        expect(root.flushDiagnostics).toHaveBeenCalledTimes(1),
      );
      expect(subscribe).toHaveBeenCalledTimes(1);
    },
    initializeAgain: initializePlatformAdapters,
    store: useSettingsStore,
    apply: applySyncedPreferencesToSettingsStore,
    storage: mobileStorageAsync,
    pendingKey,
    cacheKey: buildSyncedPreferencesStorageKey({
      backendOrigin: account.backendBaseUrl,
      userId: account.id,
    }),
    hydrate: hydrateMobilePreferencesFromCache,
    waitForLocalWrites: waitForMobilePreferenceLocalWrites,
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
  vi.clearAllMocks();
  localStorage.clear();
});
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
  root.cache = null;
  vi.restoreAllMocks();
});

describe("mobile account preference synchronization", () => {
  it("drops a retired haptics opt-out during hydration and ignores remote copies", async () => {
    const runtime = await createRuntime();
    await runtime.initialize();
    await runtime.storage.setItem(
      "lumoralingo-settings",
      JSON.stringify({ state: { mobileHapticsEnabled: false }, version: 1 }),
    );
    await runtime.store.persist.rehydrate();
    expect(runtime.store.getState()).not.toHaveProperty("mobileHapticsEnabled");
    expect(runtime.store.getState()).not.toHaveProperty(
      "setMobileHapticsEnabled",
    );
    runtime.apply({ mobileHapticsEnabled: false });
    expect(runtime.store.getState()).not.toHaveProperty("mobileHapticsEnabled");
    expect(runtime.patchPreferences).not.toHaveBeenCalled();
  });

  it("applies remote Beta choices without echoing them and queues local toggles", async () => {
    const runtime = await createRuntime();
    await runtime.initialize();
    runtime.getPreferences.mockResolvedValue({
      ...snapshot("en-US", 2),
      preferences: { betaFeaturesEnabled: true },
    });
    runtime.emit("active");
    await vi.waitFor(() =>
      expect(runtime.store.getState().betaFeaturesEnabled).toBe(true),
    );
    expect(runtime.patchPreferences).not.toHaveBeenCalled();
    runtime.store.getState().setBetaFeaturesEnabled(false);
    await vi.waitFor(() =>
      expect(runtime.patchPreferences).toHaveBeenCalledTimes(1),
    );
    expect(runtime.patchPreferences.mock.calls[0][0].changes).toEqual({
      betaFeaturesEnabled: false,
    });
    expect(
      JSON.parse((await runtime.storage.getItem(runtime.pendingKey))!),
    ).toMatchObject({ changes: { betaFeaturesEnabled: { value: false } } });
  });

  it("syncs the podcast shake to Clip preference without echoing remote changes", async () => {
    const runtime = await createRuntime();
    await runtime.initialize();
    expect(runtime.store.getState().podcastClipShakeEnabled).toBe(true);

    runtime.getPreferences.mockResolvedValue({
      ...snapshot("en-US", 2),
      preferences: {
        explanationLocale: "en-US",
        podcastClipShakeEnabled: false,
      },
    });
    runtime.emit("active");
    await vi.waitFor(() =>
      expect(runtime.store.getState().podcastClipShakeEnabled).toBe(false),
    );
    expect(runtime.patchPreferences).not.toHaveBeenCalled();

    runtime.store.getState().setPodcastClipShakeEnabled(true);
    await runtime.waitForLocalWrites();
    expect(
      JSON.parse((await runtime.storage.getItem(runtime.pendingKey))!),
    ).toMatchObject({ changes: { podcastClipShakeEnabled: { value: true } } });
    await vi.waitFor(() =>
      expect(runtime.patchPreferences).toHaveBeenCalledWith(
        expect.objectContaining({ changes: { podcastClipShakeEnabled: true } }),
        expect.anything(),
      ),
    );
  });

  it("restores and syncs account shake strength independently of enabling the gesture", async () => {
    const runtime = await createRuntime();
    runtime.store.setState({ podcastClipShakeStrength: 5 });
    await runtime.initialize();
    expect(runtime.store.getState().podcastClipShakeStrength).toBe(3);

    runtime.getPreferences.mockResolvedValue({
      ...snapshot("en-US", 2),
      preferences: {
        explanationLocale: "en-US",
        podcastClipShakeEnabled: false,
        podcastClipShakeStrength: 4,
      },
    });
    runtime.emit("active");
    await vi.waitFor(() =>
      expect(runtime.store.getState().podcastClipShakeStrength).toBe(4),
    );
    expect(runtime.patchPreferences).not.toHaveBeenCalled();

    runtime.store.getState().setPodcastClipShakeStrength(2);
    await runtime.waitForLocalWrites();
    expect(runtime.store.getState().podcastClipShakeEnabled).toBe(false);
    expect(
      JSON.parse((await runtime.storage.getItem(runtime.pendingKey))!),
    ).toMatchObject({ changes: { podcastClipShakeStrength: { value: 2 } } });
    await vi.waitFor(() =>
      expect(runtime.patchPreferences).toHaveBeenCalledWith(
        expect.objectContaining({ changes: { podcastClipShakeStrength: 2 } }),
        expect.anything(),
      ),
    );
  });

  it("restores a pending Arabic choice over the older cached system preference before any network work", async () => {
    const runtime = await createRuntime();
    await runtime.storage.setItem(
      runtime.cacheKey,
      JSON.stringify({
        ...snapshot("en-US", 1),
        preferences: {
          uiLocalePreference: "system",
          explanationLocale: "en-US",
        },
      }),
    );
    await runtime.storage.setItem(
      runtime.pendingKey,
      JSON.stringify({ uiLocalePreference: "ar-SA" }),
    );
    runtime.store.setState({ uiLocalePreference: "ar-SA" });
    await runtime.hydrate();
    expect(runtime.store.getState().uiLocalePreference).toBe("ar-SA");
    expect(runtime.getPreferences).not.toHaveBeenCalled();
    expect(runtime.patchPreferences).not.toHaveBeenCalled();
    expect(await runtime.storage.getItem(runtime.pendingKey)).not.toBeNull();
  });

  it("waits for the durable locale edit but not a held HTTP response before a native reload", async () => {
    const runtime = await createRuntime();
    await runtime.initialize();
    let acceptLocalWrite!: () => void;
    const held = new Promise<void>((resolve) => {
      acceptLocalWrite = resolve;
    });
    const setItem = runtime.storage.setItem.bind(runtime.storage);
    vi.spyOn(runtime.storage, "setItem").mockImplementation(
      async (key, value) => {
        if (key === runtime.pendingKey) await held;
        await setItem(key, value);
      },
    );
    runtime.patchPreferences.mockReturnValue(new Promise(() => undefined));
    runtime.store.getState().setUiLocalePreference("ar-SA");
    let accepted = false;
    const barrier = runtime.waitForLocalWrites().then(() => {
      accepted = true;
    });
    await vi.waitFor(() =>
      expect(runtime.storage.setItem).toHaveBeenCalledWith(
        runtime.pendingKey,
        expect.any(String),
      ),
    );
    expect(accepted).toBe(false);
    expect(runtime.patchPreferences).not.toHaveBeenCalled();
    acceptLocalWrite();
    await barrier;
    expect(accepted).toBe(true);
    expect(
      JSON.parse((await runtime.storage.getItem(runtime.pendingKey))!),
    ).toMatchObject({
      version: 2,
      changes: {
        uiLocalePreference: { id: expect.any(String), value: "ar-SA" },
      },
    });
    const { preferenceJournal } = await import("@lumoralingo/shared");
    const reopened = preferenceJournal(
      { ...runtime.storage },
      { backendOrigin: account.backendBaseUrl, userId: account.id },
    );
    reopened.activate();
    await reopened.hydrate();
    expect(reopened.getSnapshot().preferences.uiLocalePreference).toBe("ar-SA");
    expect(reopened.getSnapshot().syncStatus).toBe("offline-pending");
    reopened.retire();
  });

  it("refreshes a desktop language change on foreground without needing screen subscribers or echoing a write", async () => {
    const runtime = await createRuntime();
    await runtime.initialize();
    runtime.initializeAgain();
    expect(runtime.subscribe).toHaveBeenCalledTimes(1);
    expect(runtime.getPreferences).toHaveBeenCalledTimes(1);
    expect(runtime.store.getState().explanationLocale).toBe("en-US");
    runtime.emit("background");
    expect(runtime.getPreferences).toHaveBeenCalledTimes(1);
    runtime.getPreferences.mockResolvedValue(snapshot("zh-CN", 2));
    runtime.emit("active");
    await vi.waitFor(() =>
      expect(runtime.store.getState().explanationLocale).toBe("zh-CN"),
    );
    expect(runtime.getPreferences).toHaveBeenCalledTimes(2);
    expect(runtime.patchPreferences).not.toHaveBeenCalled();
  });

  it("defaults legacy WordWise preferences to highlights and syncs scope changes both ways", async () => {
    const runtime = await createRuntime();
    await runtime.initialize();
    expect(
      runtime.store.getState().readingWordWiseIncludeUnhighlightedCollocations,
    ).toBe(false);
    runtime.getPreferences.mockResolvedValue({
      ...snapshot("en-US", 2),
      preferences: { readingWordWiseIncludeUnhighlightedCollocations: true },
    });
    runtime.emit("active");
    await vi.waitFor(() =>
      expect(
        runtime.store.getState()
          .readingWordWiseIncludeUnhighlightedCollocations,
      ).toBe(true),
    );
    expect(runtime.patchPreferences).not.toHaveBeenCalled();
    runtime.store
      .getState()
      .setReadingWordWiseIncludeUnhighlightedCollocations(false);
    await vi.waitFor(() =>
      expect(runtime.patchPreferences).toHaveBeenCalledTimes(1),
    );
    expect(
      JSON.parse((await runtime.storage.getItem(runtime.pendingKey))!),
    ).toMatchObject({
      version: 2,
      changes: {
        readingWordWiseIncludeUnhighlightedCollocations: {
          id: expect.any(String),
          value: false,
        },
      },
    });
  });

  it("applies synced speech choices without echo and journals a later device edit", async () => {
    const runtime = await createRuntime();
    await runtime.initialize();
    runtime.getPreferences.mockResolvedValue({
      ...snapshot("en-US", 2),
      preferences: {
        lookupPronunciationSource: "server",
        lookupPronunciationServerProvider: "deepgram",
      },
    });
    runtime.emit("active");
    await vi.waitFor(() =>
      expect(runtime.store.getState().lookupPronunciationServerProvider).toBe(
        "deepgram",
      ),
    );
    expect(runtime.store.getState().lookupPronunciationSource).toBe("server");
    expect(runtime.patchPreferences).not.toHaveBeenCalled();
    runtime.patchPreferences.mockRejectedValue(new Error("offline"));
    runtime.store.getState().setLookupPronunciationSource("client");
    await vi.waitFor(() =>
      expect(runtime.patchPreferences).toHaveBeenCalledTimes(1),
    );
    expect(
      JSON.parse((await runtime.storage.getItem(runtime.pendingKey))!),
    ).toMatchObject({
      changes: { lookupPronunciationSource: { value: "client" } },
    });
    expect(runtime.store.getState().lookupPronunciationServerProvider).toBe(
      "deepgram",
    );
  });

  it("retries a failed startup read on the next foreground event", async () => {
    const runtime = await createRuntime();
    runtime.getPreferences.mockRejectedValueOnce(new Error("offline"));
    await runtime.initialize();
    expect(runtime.getPreferences).toHaveBeenCalledTimes(1);
    expect(runtime.store.getState().explanationLocale).toBe("en-US");
    runtime.getPreferences.mockResolvedValue(snapshot("zh-CN", 2));
    runtime.emit("active");
    await vi.waitFor(() =>
      expect(runtime.store.getState().explanationLocale).toBe("zh-CN"),
    );
    expect(runtime.getPreferences).toHaveBeenCalledTimes(2);
    expect(runtime.patchPreferences).not.toHaveBeenCalled();
  });

  it("coalesces repeated foreground events while the account read is in flight", async () => {
    const runtime = await createRuntime();
    await runtime.initialize();
    let resolveRead!: (value: SyncedPreferencesSnapshot) => void;
    runtime.getPreferences.mockReturnValue(
      new Promise((resolve) => {
        resolveRead = resolve;
      }),
    );
    runtime.emit("active");
    runtime.emit("background");
    runtime.emit("active");
    await vi.waitFor(() =>
      expect(runtime.getPreferences).toHaveBeenCalledTimes(2),
    );
    resolveRead(snapshot("zh-CN", 2));
    await vi.waitFor(() =>
      expect(runtime.store.getState().explanationLocale).toBe("zh-CN"),
    );
    expect(runtime.getPreferences).toHaveBeenCalledTimes(2);
  });

  it("preserves a queued offline language choice over the remote value", async () => {
    const runtime = await createRuntime();
    await runtime.initialize();
    runtime.store.getState().setExplanationLocale("zh-CN");
    await vi.waitFor(() =>
      expect(runtime.patchPreferences).toHaveBeenCalledTimes(1),
    );
    const firstOperation =
      runtime.patchPreferences.mock.calls[0][0].operation_id;
    runtime.emit("active");
    await vi.waitFor(() =>
      expect(runtime.patchPreferences).toHaveBeenCalledTimes(2),
    );
    expect(runtime.getPreferences).toHaveBeenCalledTimes(2);
    expect(runtime.store.getState().explanationLocale).toBe("zh-CN");
    expect(
      JSON.parse((await runtime.storage.getItem(runtime.pendingKey))!),
    ).toMatchObject({
      version: 2,
      changes: {
        explanationLocale: { id: expect.any(String), value: "zh-CN" },
      },
      sending: { operation_id: firstOperation },
    });
    expect(runtime.patchPreferences.mock.calls[1][0].operation_id).toBe(
      firstOperation,
    );
  });
});
