import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authService,
  AuthRuntimeChangedError,
  subscribeApiMutations,
} from "@noquitlingo/api";
import {
  ClientReadCache,
  createCacheScope,
  createMemoryCacheStorage,
  navigationContinueResource,
  podcastRecentResource,
} from "@noquitlingo/shared/client-cache";
import { snapshotLocalResource } from "@noquitlingo/shared/local-data";
import { createWebLocalFixture } from "../test/localDataFixture";
import { createOrUpdateAccountProfile } from "../auth/accountProfiles";
import { getWebClientCache } from "../lib/webClientCache";
import { resolveApiUrl, resolveWsUrl } from "../utils/backendEndpoint";
import {
  buildContentAssetUrl,
  resolveBackendResourceUrl,
} from "../utils/mediaUrl";
import {
  getDesktopExportedAudioPath,
  setDesktopExportedAudioPath,
} from "../utils/desktopAudioLibrary";
import {
  activateAccountById,
  apiGet,
  apiPost,
  authFetch,
  bindDesktopLocalAuthProfile,
  getAuthSessionScope,
  initializeAuthBaseUrlFromStorage,
  resolveAuthenticatedWebSocketUrl,
} from "./auth";
import { syncPosition } from "./podcast";

// This unit verifies routing, not asynchronous browser database startup.
vi.mock("../lib/webClientCache", () => ({
  getWebClientCache: () => mocks.cache,
}));
const mocks = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  getRuntimeInfo: vi.fn(),
}));
vi.mock("../utils/desktopBridge", () => ({
  isDesktopRuntime: () => true,
  getDesktopRuntimeInfo: mocks.getRuntimeInfo,
  getDesktopLocalProfile: async () => null,
  loadDesktopSettingsSnapshot: async () => ({ desktopRuntimeMode: "cloud" }),
  listDesktopDirectory: async () => [],
  getDesktopSystemPath: async () => null,
  statDesktopPath: async () => null,
}));
vi.mock("../utils/desktopFileSystem", () => ({
  getDesktopAppDataFilePath: async () => null,
  readDesktopJsonFile: async () => null,
  writeDesktopJsonFile: async () => true,
}));

let storage: Pick<Storage, "getItem" | "setItem" | "removeItem">;
beforeEach(() => {
  vi.stubEnv("VITE_NOQUITLINGO_CLOUD_API_ORIGIN", "https://native.test");
  mocks.cache = new ClientReadCache(createMemoryCacheStorage());
  const values = new Map<string, string>();
  storage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
  vi.stubGlobal("localStorage", storage);
  mocks.getRuntimeInfo.mockReset().mockResolvedValue({
    backendMode: "sidecar",
    backendBaseUrl: "http://127.0.0.1:31801",
  });
});
afterEach(async () => {
  await bindDesktopLocalAuthProfile(undefined, storage);
  authService.setSessionScope(null);
  mocks.cache.dispose();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("Desktop Local-Only central auth runtime", () => {
  it("binds a stable non-null local scope with no remote account and keeps audio through sidecar port changes", async () => {
    initializeAuthBaseUrlFromStorage(storage);
    await bindDesktopLocalAuthProfile("profile-a", storage);
    const scope = createCacheScope("http://desktop.local", "local:profile-a");
    expect(getAuthSessionScope()).toBe(scope);
    expect(await authService.getVerifiedLocalSubject(scope)).toBe(
      "local:profile-a",
    );
    await setDesktopExportedAudioPath(44101, "D:/fixture/local-a.mp3");
    const old = authService.captureRuntimeGuard();
    mocks.getRuntimeInfo.mockResolvedValue({
      backendMode: "sidecar",
      backendBaseUrl: "http://127.0.0.1:31802",
    });
    await bindDesktopLocalAuthProfile("profile-a", storage);
    expect(old()).toBe(false);
    expect(getAuthSessionScope()).toBe(scope);
    expect(authService.getBaseUrl()).toBe("http://127.0.0.1:31802");
    expect(await authService.getVerifiedLocalSubject(scope)).toBe(
      "local:profile-a",
    );
    const canceled = AbortSignal.abort();
    expect(
      await authService.getVerifiedLocalSubject(scope, canceled),
    ).toBeNull();
    await bindDesktopLocalAuthProfile("profile-b", storage);
    expect(await authService.getVerifiedLocalSubject(scope)).toBeNull();
    expect(
      await authService.getVerifiedLocalSubject(getAuthSessionScope()!),
    ).toBe("local:profile-b");
    await bindDesktopLocalAuthProfile(undefined, storage);
    expect(await authService.getVerifiedLocalSubject(scope)).toBeNull();
  });

  it("routes local HTTP, assets, and WS without saved remote tokens, then restores the remote account and isolates audio", async () => {
    const account = createOrUpdateAccountProfile(
      {
        email: "fixture@example.test",
        backendBaseUrl: "https://remote.example.test",
      },
      storage,
    );
    activateAccountById(account.id, storage);
    await authService.setAccessToken("remote-test-token", 3600);
    const savedRegistry = storage.getItem("auth_account_registry_v1");
    const remoteScope = getAuthSessionScope();
    await setDesktopExportedAudioPath(44102, "D:/fixture/remote.mp3");
    await bindDesktopLocalAuthProfile("profile-b", storage);
    const localScope = getAuthSessionScope();
    expect(localScope).toBe(
      createCacheScope("http://desktop.local", "local:profile-b"),
    );
    expect(getDesktopExportedAudioPath(44102)).toBeNull();
    await setDesktopExportedAudioPath(44102, "D:/fixture/local-b.mp3");
    const current = authService.captureRuntimeGuard();
    initializeAuthBaseUrlFromStorage(storage);
    expect(current()).toBe(true);
    expect(getAuthSessionScope()).toBe(localScope);
    expect(await authService.getAccessToken()).toBeNull();
    const fetchMock = vi.fn(
      async () =>
        new Response("{}", { headers: { "content-type": "application/json" } }),
    );
    vi.stubGlobal("fetch", fetchMock);
    await apiGet("/api/content/continue");
    const [url, options] = fetchMock.mock.calls[0] as unknown as [
      string,
      RequestInit,
    ];
    expect(url).toBe("http://127.0.0.1:31801/api/content/continue");
    expect(
      new Headers(options.headers).get("X-NoQuitLingo-Local-Profile-Id"),
    ).toBe("profile-b");
    expect(new Headers(options.headers).has("Authorization")).toBe(false);
    expect(options.credentials).toBe("omit");
    expect(resolveApiUrl("/api/content/continue")).toBe(url);
    expect(resolveWsUrl("/api/voice/ws")).toBe(
      "ws://127.0.0.1:31801/api/voice/ws",
    );
    const ws = new URL(await resolveAuthenticatedWebSocketUrl("/api/voice/ws"));
    expect(ws.searchParams.get("local_profile_id")).toBe("profile-b");
    expect(ws.searchParams.has("token")).toBe(false);
    const asset = new URL(buildContentAssetUrl("epub:fixture:0", "cover.png"));
    expect(asset.origin).toBe("http://127.0.0.1:31801");
    expect(asset.searchParams.get("local_profile_id")).toBe("profile-b");
    expect(asset.searchParams.has("token")).toBe(false);
    expect(
      resolveBackendResourceUrl(
        "https://remote.example.test/api/content/asset?path=cover.png",
      ),
    ).not.toContain("local_profile_id");
    const mutations = vi.fn();
    const unsubscribe = subscribeApiMutations(mutations);
    try {
      await apiPost("/api/podcast/progress", {
        episode_id: 44102,
        position: 10,
      });
      expect(mutations).toHaveBeenCalledWith({
        scope: localScope,
        method: "POST",
        path: "/api/podcast/progress",
      });
    } finally {
      unsubscribe();
    }
    expect(storage.getItem("auth_account_registry_v1")).toBe(savedRegistry);
    expect(storage.getItem("access_token")).toBe("remote-test-token");
    await bindDesktopLocalAuthProfile(undefined, storage);
    expect(current()).toBe(false);
    expect(getAuthSessionScope()).toBe(remoteScope);
    expect(authService.getBaseUrl()).toBe("https://remote.example.test");
    expect(await authService.getAccessToken()).toBe("remote-test-token");
    expect(getDesktopExportedAudioPath(44102)).toBe("D:/fixture/remote.mp3");
    await bindDesktopLocalAuthProfile("profile-b", storage);
    expect(getDesktopExportedAudioPath(44102)).toBe("D:/fixture/local-b.mp3");
    expect(current()).toBe(false);
  });

  it("writes periodic Local-Only cursors without broadcasting a mutation, but still publishes a finish", async () => {
    await bindDesktopLocalAuthProfile("profile-cursor", storage);
    const cache = getWebClientCache();
    cache.setScope(getAuthSessionScope());
    const { runtime, dispose } = await createWebLocalFixture(cache);
    const continued = vi.fn(async () => Response.json({ items: [] }));
    const recent = vi.fn(async () => Response.json([]));
    const home = snapshotLocalResource(
      "navigation",
      navigationContinueResource(continued, {
        includeDeviceLocal: true,
        locale: "en-US",
      }),
    );
    const played = snapshotLocalResource(
      "podcast",
      podcastRecentResource(recent, "en-US"),
    );
    const fetchMock = vi.fn(async (_url: string, _options: RequestInit) =>
      Response.json({ success: true }),
    );
    vi.stubGlobal("fetch", fetchMock);
    const mutations = vi.fn();
    const unsubscribe = subscribeApiMutations(mutations);
    const path = "/api/podcast/episode/7/position/sync";
    try {
      await Promise.all([
        runtime.synchronize(home),
        runtime.synchronize(played),
      ]);
      await syncPosition(
        7,
        { position: 20, isFinished: true },
        { periodic: true },
      );
      const [url, options] = fetchMock.mock.calls[0]!;
      expect(url).toBe(`http://127.0.0.1:31801${path}`);
      expect(
        new Headers(options.headers).get("X-NoQuitLingo-Local-Profile-Id"),
      ).toBe("profile-cursor");
      expect(JSON.parse(String(options.body))).toMatchObject({
        position_seconds: 20,
        is_finished: true,
      });
      expect(mutations).not.toHaveBeenCalled();
      expect(continued).toHaveBeenCalledTimes(1);
      expect(recent).toHaveBeenCalledTimes(1);
      await Promise.all([
        runtime.synchronize(home),
        runtime.synchronize(played),
      ]);
      expect(continued).toHaveBeenCalledTimes(2);
      expect(recent).toHaveBeenCalledTimes(2);

      await syncPosition(7, { position: 60, isFinished: true });
      expect(mutations).toHaveBeenCalledExactlyOnceWith({
        scope: getAuthSessionScope(),
        method: "POST",
        path,
      });
    } finally {
      unsubscribe();
      dispose();
    }
  });

  it("reacquires recently played after an accepted sidecar finish, not after a cursor conflict", async () => {
    await bindDesktopLocalAuthProfile("profile-completion", storage);
    const cache = getWebClientCache();
    cache.setScope(getAuthSessionScope());
    const { runtime, dispose } = await createWebLocalFixture(cache);
    const played = snapshotLocalResource(
      "podcast",
      podcastRecentResource(authFetch, "en-US"),
    );
    const expire = vi.spyOn(runtime, "requestResourceRefresh");
    const older = Promise.withResolvers<Response>();
    const recent = vi
      .fn(async () => Response.json([]))
      .mockReturnValueOnce(older.promise);
    let conflict = true;
    vi.stubGlobal("fetch", async (url: string) => {
      if (url.endsWith("/recently-played")) return recent();
      if (url.endsWith("/position/sync"))
        return Response.json({
          success: true,
          is_finished: true,
          conflict_resolved: conflict,
        });
      throw new Error(`Unexpected fixture request: ${url}`);
    });
    try {
      const beforeFinish = runtime.synchronize(played);
      await vi.waitFor(() => expect(recent).toHaveBeenCalledOnce());
      const complete = () =>
        syncPosition(
          7,
          { position: 60, isFinished: true },
          { completion: true },
        );
      await complete();
      expect(expire).not.toHaveBeenCalled();

      conflict = false;
      await complete();
      expect(recent).toHaveBeenCalledOnce();
      older.resolve(
        Response.json([
          {
            episode: {
              id: 7,
              title: "Episode",
              position_seconds: 10,
              duration_seconds: 60,
            },
            feed: { id: 1, title: "Station" },
          },
        ]),
      );
      await beforeFinish;
      await vi.waitFor(async () => {
        expect(recent).toHaveBeenCalledTimes(2);
        expect((await played.read(await runtime.context())).data).toEqual([]);
      });
    } finally {
      dispose();
    }
  });

  it("fails closed while resolving local transport and rejects a stale ABA binding", async () => {
    let finish!: (value: unknown) => void;
    mocks.getRuntimeInfo.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      }),
    );
    const old = expect(
      bindDesktopLocalAuthProfile("profile-c", storage),
    ).rejects.toBeInstanceOf(AuthRuntimeChangedError);
    expect(getAuthSessionScope()).toBeNull();
    expect(() => resolveApiUrl("/api/content/continue")).toThrow(
      AuthRuntimeChangedError,
    );
    await bindDesktopLocalAuthProfile(null, storage);
    await bindDesktopLocalAuthProfile("profile-c", storage);
    finish({
      backendMode: "sidecar",
      backendBaseUrl: "http://127.0.0.1:39999",
    });
    await old;
    expect(authService.getBaseUrl()).toBe("http://127.0.0.1:31801");
  });

  it("rejects external or non-loopback transport for local identity", async () => {
    mocks.getRuntimeInfo.mockResolvedValue({
      backendMode: "external",
      backendBaseUrl: "http://127.0.0.1:31801",
    });
    await expect(
      bindDesktopLocalAuthProfile("profile-d", storage),
    ).rejects.toThrow("desktop_local_auth_unavailable");
    mocks.getRuntimeInfo.mockResolvedValue({
      backendMode: "sidecar",
      backendBaseUrl: "https://remote.example.test",
    });
    await expect(
      bindDesktopLocalAuthProfile("profile-d", storage),
    ).rejects.toThrow("desktop_local_auth_unavailable");
    expect(getAuthSessionScope()).toBeNull();
    expect(await authService.getAccessToken()).toBeNull();
  });
});
