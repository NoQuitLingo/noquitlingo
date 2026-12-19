import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// Transform the large application dependency graph during discovery, not inside
// a timed account mutation. Each test still gets fresh modules via resetModules.
// Otherwise a cold transform can outlive its test and mutate the next fixture.
import "./platform-init";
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
  vi.spyOn(authService, "getCurrentUserWithAdmission").mockImplementation(
    async () => ({
      user: {
        id: "user-a",
        email: "a@example.com",
        username: null,
        avatar_url: null,
        role: "user",
        is_active: true,
        created_at: "2026-09-07T00:00:00Z",
      },
      scope: authService.getSessionScope(),
      reboundFrom: null,
      isCurrent: authService.captureRuntimeGuard(),
    }),
  );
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
  vi.unstubAllGlobals();
});

describe("mobile account/cache runtime", () => {
  it.each(["startup", "login"])(
    "admits the retained owner during %s without exposing the temporary scope",
    async (entry) => {
      const app = await runtime();
      vi.mocked(app.authService.getCurrentUserWithAdmission).mockRestore();
      const { ACCOUNT_OWNERS_STORAGE_KEY } =
        await import("@lumoralingo/shared");
      const { mobileStorageAsync } = await import("./mmkvStorage");
      await mobileStorageAsync.setItem(
        ACCOUNT_OWNERS_STORAGE_KEY,
        JSON.stringify({
          version: 1,
          owners: [
            {
              backendBaseUrl: "https://account.example.com",
              subject: "user-a",
              profileId: "retained-a",
              email: "a@example.com",
              createdAt: "2026-01-01T00:00:00Z",
            },
          ],
        }),
      );
      const token = `fixture.${btoa(JSON.stringify({ sub: "user-a" }))}.signature`;
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async (url) =>
            new Response(
              JSON.stringify(
                String(url).endsWith("/login")
                  ? {
                      access_token: token,
                      expires_in: 3600,
                      refresh_token: "fixture-refresh",
                    }
                  : {
                      id: "user-a",
                      email: "a@example.com",
                      username: null,
                      avatar_url: null,
                      role: "user",
                      is_active: true,
                      created_at: "2026-01-01T00:00:00Z",
                    },
              ),
              { status: 200 },
            ),
        ),
      );
      vi.clearAllMocks();
      if (entry === "startup") {
        await app.authService.setAccessToken(token, 3600);
        await app.state()._initialize();
      } else {
        await app.state().login("a@example.com", "unused");
      }
      expect(app.state()).toMatchObject({
        sessionScope: app.scope("retained-a"),
        user: { id: "user-a" },
        isLoading: false,
      });
      expect(app.authService.getSessionScope()).toBe(app.scope("retained-a"));
      expect((await app.readMobileAccountRegistry()).activeAccountId).toBe(
        "retained-a",
      );
      expect(cache.setScope).not.toHaveBeenCalledWith(app.scope("a"));
      expect(cache.setScope).toHaveBeenLastCalledWith(app.scope("retained-a"));
      expect(bindNativeCacheOwner).toHaveBeenLastCalledWith(
        app.scope("retained-a"),
      );
      const { refreshActiveNativePodcastSyncScopeId } =
        await import("./persistenceScope");
      const { warmAuthenticatedSseHeader } = await import("./sseAuthCache");
      expect(refreshActiveNativePodcastSyncScopeId).toHaveBeenCalledOnce();
      expect(warmAuthenticatedSseHeader).toHaveBeenCalledOnce();
    },
  );

  it("withholds learning admission while the account still requires email verification", async () => {
    const app = await runtime();
    const admission = await app.authService.getCurrentUserWithAdmission();
    vi.mocked(
      app.authService.getCurrentUserWithAdmission,
    ).mockResolvedValueOnce({
      ...admission,
      user: {
        ...admission.user!,
        is_verified: false,
        email_verification_required: true,
      },
    });
    await app.state()._initialize();
    expect(app.state().user?.email_verification_required).toBe(true);
    expect(cache.setScope).not.toHaveBeenCalledWith(app.scope("a"));
    await app.state().refreshUser();
    expect(cache.setScope).toHaveBeenLastCalledWith(app.scope("a"));
  });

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
    const { useSettingsStore } = await import("@lumoralingo/store");
    app.applySyncedPreferencesToSettingsStore({
      liveAssistantModel: "gpt-live-1.1",
    });
    expect(useSettingsStore.getState().liveAssistantModel).toBe("gpt-live-1.1");
    const switching = app.activateMobileAccountById("b");
    expect(useSettingsStore.getState().liveAssistantModel).toBeUndefined();
    expect(app.state().user).toBeNull();
    expect(cache.setScope).toHaveBeenLastCalledWith(null);
    expect(bindNativeCacheOwner).toHaveBeenLastCalledWith(null);
    await switching;
    expect(app.authService.getSessionScope()).toBe(app.scope("b"));
    // The second account has no cached snapshot and its first read is pending.
    expect(useSettingsStore.getState().liveAssistantModel).toBeUndefined();
    expect(app.state().user).toBeNull();
  });

  it("removes only the inactive account's cache and preserves the admitted active account", async () => {
    const app = await runtime();
    await app.state()._initialize();
    const { refreshActiveNativePodcastSyncScopeId } =
      await import("./persistenceScope");
    const { invalidateAuthenticatedSseHeader, warmAuthenticatedSseHeader } =
      await import("./sseAuthCache");
    vi.clearAllMocks();
    const forgetSession = vi.spyOn(app.authService, "forgetCachedSession");
    const registry = await app.removeMobileAccountById("b");
    expect(registry.activeAccountId).toBe("a");
    expect(registry.accounts.map((account) => account.id)).toEqual(["a"]);
    expect(forgetSession).toHaveBeenCalledWith(
      app.scope("b"),
      expect.anything(),
    );
    expect(cache.invalidateScope).toHaveBeenCalledWith(app.scope("b"));
    expect(cache.invalidateScope).toHaveBeenCalledTimes(1);
    expect(app.authService.getSessionScope()).toBe(app.scope("a"));
    expect(app.state().user?.id).toBe("user-a");
    expect(bindNativeCacheOwner).not.toHaveBeenCalled();
    expect(app.authService.getCurrentUserWithAdmission).not.toHaveBeenCalled();
    expect(refreshActiveNativePodcastSyncScopeId).not.toHaveBeenCalled();
    expect(invalidateAuthenticatedSseHeader).not.toHaveBeenCalled();
    expect(warmAuthenticatedSseHeader).not.toHaveBeenCalled();
  });

  it("still retires the active account's runtime and display when removing it", async () => {
    const app = await runtime();
    await app.state()._initialize();
    vi.clearAllMocks();
    const registry = await app.removeMobileAccountById("a");
    expect(registry.activeAccountId).toBeNull();
    expect(registry.accounts.map((account) => account.id)).toEqual(["b"]);
    expect(app.authService.getSessionScope()).toBeNull();
    expect(app.state().user).toBeNull();
    expect(cache.invalidateScope).toHaveBeenCalledWith(app.scope("a"));
    expect(bindNativeCacheOwner).toHaveBeenLastCalledWith(null);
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
