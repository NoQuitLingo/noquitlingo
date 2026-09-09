import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
vi.mock("expo-localization", () => ({
  getLocales: () => [{ languageTag: "en-US" }],
}));

const cache = vi.hoisted(() => ({
  setScope: vi.fn(),
  invalidateScope: vi.fn(async () => true),
}));
const bindNativeCacheOwner = vi.hoisted(() => vi.fn());
vi.mock("../features/podcast/media3Audio", () => ({
  bindMedia3PlaybackCacheOwner: bindNativeCacheOwner,
}));
vi.mock("./mobileClientCache", () => ({ getMobileClientCache: () => cache }));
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

async function runtime() {
  const { authService, preferencesApi } = await import("@lumoralingo/api");
  const { ACCOUNT_REGISTRY_STORAGE_KEY } = await import("@lumoralingo/shared");
  const { createCacheScope } = await import("@lumoralingo/shared/client-cache");
  const { useAuthStore } = await import("@lumoralingo/store");
  const { mobileStorageAsync } = await import("./mmkvStorage");
  const platform = await import("./platform-init");
  await mobileStorageAsync.setItem(
    ACCOUNT_REGISTRY_STORAGE_KEY,
    JSON.stringify({
      version: 1,
      activeAccountId: "a",
      migratedLegacy: true,
      tokensByAccountId: {},
      accounts: ["a", "b"].map((id) => ({
        id,
        email: `${id}@example.com`,
        backendBaseUrl: "https://account.example.com",
        status: "active",
      })),
    }),
  );
  // A hanging preferences endpoint must not delay auth scope binding/startup.
  vi.spyOn(preferencesApi, "getPreferences").mockReturnValue(
    new Promise(() => undefined),
  );
  vi.spyOn(authService, "getCachedCurrentUser").mockResolvedValue(null);
  vi.spyOn(authService, "getCurrentUser").mockResolvedValue({
    id: "user-a",
    email: "a@example.com",
    username: null,
    avatar_url: null,
    role: "user",
    is_active: true,
    created_at: "2026-09-07T00:00:00Z",
  });
  platform.initializePlatformAdapters();
  await platform.initializeAuthRuntimeFromStorage();
  const scope = (id: string) =>
    createCacheScope("https://account.example.com", id);
  return { ...platform, authService, state: useAuthStore.getState, scope };
}
beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
});
afterEach(async () => {
  const { useAuthStore } = await import("@lumoralingo/store");
  useAuthStore.getState()._clearSession();
  vi.restoreAllMocks();
});

describe("mobile account/cache runtime", () => {
  it("binds the actual backend/account and enables cache only after admission", async () => {
    const app = await runtime();
    expect(app.authService.getSessionScope()).toBe(app.scope("a"));
    expect(cache.setScope).not.toHaveBeenCalledWith(app.scope("a"));
    await app.state()._initialize();
    expect(cache.setScope).toHaveBeenLastCalledWith(app.scope("a"));
    expect(bindNativeCacheOwner).toHaveBeenLastCalledWith(app.scope("a"));
  });

  it("suspends old display synchronously before switching two accounts on one backend", async () => {
    const app = await runtime();
    await app.state()._initialize();
    const switching = app.activateMobileAccountById("b");
    expect(app.state().user).toBeNull();
    expect(cache.setScope).toHaveBeenLastCalledWith(null);
    expect(bindNativeCacheOwner).toHaveBeenLastCalledWith(null);
    await switching;
    expect(app.authService.getSessionScope()).toBe(app.scope("b"));
    expect(app.state().user).toBeNull();
  });

  it("removes only the inactive account's cache and preserves the admitted active account", async () => {
    const app = await runtime();
    await app.state()._initialize();
    await app.removeMobileAccountById("b");
    expect(cache.invalidateScope).toHaveBeenCalledWith(app.scope("b"));
    expect(app.authService.getSessionScope()).toBe(app.scope("a"));
    expect(app.state().user?.id).toBe("user-a");
  });

  it("token revocation immediately disables display and purges that scope", async () => {
    const app = await runtime();
    await app.state()._initialize();
    await app.authService.clearTokens();
    expect(app.state().user).toBeNull();
    expect(cache.setScope).toHaveBeenLastCalledWith(null);
    expect(cache.invalidateScope).toHaveBeenCalledWith(app.scope("a"));
    expect(bindNativeCacheOwner).toHaveBeenLastCalledWith(null);
  });
});
