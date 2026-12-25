import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  localAdmissionGeneration: 0,
  requestHeadersProvider: null as
    null | (() => Promise<Record<string, string>>),
  sharedAuthFetch: vi.fn(async () => new Response("{}")),
  sharedApiGet: vi.fn(async () => ({ ok: true })),
  sharedApiPost: vi.fn(async () => ({ ok: true })),
  desktopBridge: {
    getDesktopLocalProfile: vi.fn(),
    getDesktopRuntimeInfo: vi.fn(),
    isDesktopRuntime: vi.fn(),
    loadDesktopSettingsSnapshot: vi.fn(),
  },
}));

vi.mock("@noquitlingo/api", () => ({
  ApiError: class ApiError extends Error {},
  apiDelete: vi.fn(async () => ({ ok: true })),
  apiGet: mocks.sharedApiGet,
  apiPatch: vi.fn(async () => ({ ok: true })),
  apiPost: mocks.sharedApiPost,
  apiPut: vi.fn(async () => ({ ok: true })),
  authFetch: mocks.sharedAuthFetch,
  authService: {
    captureRuntimeGuard: () => {
      const generation = mocks.localAdmissionGeneration;
      return () => generation === mocks.localAdmissionGeneration;
    },
    captureLocalAdmissionGuard: () => {
      const generation = mocks.localAdmissionGeneration;
      return () => generation === mocks.localAdmissionGeneration;
    },
    changePassword: vi.fn(),
    checkRegistrationStatus: vi.fn(),
    clearTokens: vi.fn(),
    getAccessToken: vi.fn(),
    getBaseUrl: vi.fn(),
    getCurrentUser: vi.fn(),
    getCurrentUserWithAdmission: vi.fn(),
    getCachedCurrentUser: vi.fn(),
    subscribeAccessToken: vi.fn(),
    isTokenExpired: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
    refreshAccessToken: vi.fn(),
    register: vi.fn(),
    setAccessToken: vi.fn(),
    setBaseUrl: vi.fn(),
    setRequestHeadersProvider: vi.fn(
      (provider: () => Promise<Record<string, string>>) => {
        mocks.requestHeadersProvider = provider;
      },
    ),
    setStorage: vi.fn(),
  },
}));

vi.mock("@noquitlingo/shared", () => ({
  createAccountAwareTokenStorage: vi.fn(),
  normalizeBackendOrigin: (value: string) => value,
}));

vi.mock("../auth/accountProfiles", () => ({
  getActiveAccountBackendOrigin: vi.fn(() => ""),
  migrateLegacySingleAccount: vi.fn(),
  readAccountRegistry: vi.fn(() => ({ accounts: [], activeAccountId: null })),
  removeAccountProfile: vi.fn(() => ({ accounts: [], activeAccountId: null })),
  setActiveAccount: vi.fn(),
  syncLegacyTokenFromActiveAccount: vi.fn(),
}));

vi.mock("../utils/desktopBridge", () => mocks.desktopBridge);
// This unit exercises header injection, not the application cache runtime.
vi.mock("../lib/webClientCache", () => ({ getWebClientCache: vi.fn() }));

import { apiGet, apiPost, authFetch } from "./auth";

function headerFromCall(
  fn: ReturnType<typeof vi.fn>,
  index = 0,
  optionsIndex = 1,
): Headers {
  const options = fn.mock.calls[index]?.[optionsIndex] as
    RequestInit | undefined;
  return new Headers(options?.headers || {});
}

describe("desktop local profile API auth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.desktopBridge.isDesktopRuntime.mockReturnValue(false);
    mocks.desktopBridge.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "cloud",
    });
    mocks.desktopBridge.getDesktopRuntimeInfo.mockResolvedValue({
      backendMode: "external",
      backendBaseUrl: "http://127.0.0.1:8000",
    });
    mocks.desktopBridge.getDesktopLocalProfile.mockResolvedValue(null);
  });

  it("registers a package-level header provider for shared API callers", async () => {
    mocks.desktopBridge.isDesktopRuntime.mockReturnValue(true);
    mocks.desktopBridge.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "local-only",
    });
    mocks.desktopBridge.getDesktopRuntimeInfo.mockResolvedValue({
      backendMode: "managed",
      backendBaseUrl: "http://127.0.0.1:8000",
    });
    mocks.desktopBridge.getDesktopLocalProfile.mockResolvedValue({
      localProfileId: "local-profile-1",
    });

    expect(mocks.requestHeadersProvider).toEqual(expect.any(Function));
    await expect(mocks.requestHeadersProvider?.()).resolves.toEqual({
      "Accept-Language": "en-US",
      "X-NoQuitLingo-Local-Profile-Id": "local-profile-1",
    });
  });

  it("adds the local profile header for Desktop Local-Only API calls", async () => {
    mocks.desktopBridge.isDesktopRuntime.mockReturnValue(true);
    mocks.desktopBridge.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "local-only",
    });
    mocks.desktopBridge.getDesktopRuntimeInfo.mockResolvedValue({
      backendMode: "managed",
      backendBaseUrl: "http://127.0.0.1:8000",
    });
    mocks.desktopBridge.getDesktopLocalProfile.mockResolvedValue({
      localProfileId: "local-profile-1",
    });

    await apiGet("/api/podcast/playlists");
    await apiPost(
      "/api/podcast/playlists",
      { name: "Focus" },
      {
        headers: { "X-Existing": "1" },
      },
    );
    await authFetch("/api/podcast/opml/export");

    expect(
      headerFromCall(mocks.sharedApiGet).get("X-NoQuitLingo-Local-Profile-Id"),
    ).toBe("local-profile-1");
    expect(headerFromCall(mocks.sharedApiPost, 0, 2).get("X-Existing")).toBe(
      "1",
    );
    expect(
      headerFromCall(mocks.sharedApiPost, 0, 2).get(
        "X-NoQuitLingo-Local-Profile-Id",
      ),
    ).toBe("local-profile-1");
    expect(
      headerFromCall(mocks.sharedAuthFetch).get(
        "X-NoQuitLingo-Local-Profile-Id",
      ),
    ).toBe("local-profile-1");
  });

  it("does not add the local profile header outside Local-Only mode", async () => {
    mocks.desktopBridge.isDesktopRuntime.mockReturnValue(true);
    mocks.desktopBridge.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "cloud",
    });
    mocks.desktopBridge.getDesktopLocalProfile.mockResolvedValue({
      localProfileId: "local-profile-1",
    });

    await apiGet("/api/podcast/playlists");

    expect(
      headerFromCall(mocks.sharedApiGet).has("X-NoQuitLingo-Local-Profile-Id"),
    ).toBe(false);
  });

  it("does not add the local profile header when Local-Only settings point at an external backend", async () => {
    mocks.desktopBridge.isDesktopRuntime.mockReturnValue(true);
    mocks.desktopBridge.loadDesktopSettingsSnapshot.mockResolvedValue({
      desktopRuntimeMode: "local-only",
    });
    mocks.desktopBridge.getDesktopRuntimeInfo.mockResolvedValue({
      backendMode: "external",
      backendBaseUrl: "http://127.0.0.1:8000",
    });
    mocks.desktopBridge.getDesktopLocalProfile.mockResolvedValue({
      localProfileId: "local-profile-1",
    });

    await apiGet("/api/podcast/playlists");

    expect(
      headerFromCall(mocks.sharedApiGet).has("X-NoQuitLingo-Local-Profile-Id"),
    ).toBe(false);
  });
});
