import { afterEach, describe, expect, it, vi } from "vitest";
import { authService } from "@lumoralingo/api";
import {
  applyMobilePdfAuthToken,
  checkRegistrationStatus,
  initializeAuthBaseUrlFromSettings,
  initializeAuthBaseUrlFromStorage,
  initializeMobilePdfAuthFromStorage,
  MOBILE_PDF_BACKEND_ORIGIN_STORAGE_KEY,
} from "../auth";
import {
  ACCOUNT_REGISTRY_STORAGE_KEY,
  LEGACY_ACCESS_TOKEN_KEY,
  LEGACY_TOKEN_EXPIRY_KEY,
} from "../../auth/accountProfiles";

function createJsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  authService.setBaseUrl("");
});

describe("auth backend base url", () => {
  it("uses configured base url for auth endpoints", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(createJsonResponse({ registration_allowed: true }));

    initializeAuthBaseUrlFromSettings({
      backendOverrideEnabled: true,
      backendBaseUrl: "https://demo.example.com/",
    });

    await checkRegistrationStatus();

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://demo.example.com/api/auth/registration-status",
      { headers: expect.any(Headers) },
    );
    expect(authService.getBaseUrl()).toBe("https://demo.example.com");
  });

  it("falls back to same-origin auth endpoints when override is disabled", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(createJsonResponse({ registration_allowed: true }));

    initializeAuthBaseUrlFromSettings({
      backendOverrideEnabled: false,
      backendBaseUrl: "https://demo.example.com",
    });

    await checkRegistrationStatus();

    expect(fetchSpy).toHaveBeenCalledWith("/api/auth/registration-status", {
      headers: expect.any(Headers),
    });
    expect(authService.getBaseUrl()).toBe("");
  });

  it("loads auth base url from persisted settings", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(createJsonResponse({ registration_allowed: true }));

    initializeAuthBaseUrlFromStorage({
      getItem: (key: string) =>
        key === "user_settings"
          ? JSON.stringify({
              backendOverrideEnabled: true,
              backendBaseUrl: "https://persisted.example.com/",
            })
          : null,
      setItem: () => {},
      removeItem: () => {},
    });

    await checkRegistrationStatus();

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://persisted.example.com/api/auth/registration-status",
      { headers: expect.any(Headers) },
    );
    expect(authService.getBaseUrl()).toBe("https://persisted.example.com");
  });

  it("uses the native mobile PDF backend origin when initialized for WebView", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(createJsonResponse({ registration_allowed: true }));
    const storage = new Map<string, string>();
    storage.set(
      MOBILE_PDF_BACKEND_ORIGIN_STORAGE_KEY,
      "http://192.168.0.101:8000/",
    );

    initializeMobilePdfAuthFromStorage({
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });

    await checkRegistrationStatus();

    expect(fetchSpy).toHaveBeenCalledWith(
      "http://192.168.0.101:8000/api/auth/registration-status",
      { headers: expect.any(Headers) },
    );
    expect(authService.getBaseUrl()).toBe("http://192.168.0.101:8000");
  });

  it("keeps same-origin API calls for mobile PDF on the Vite dev server", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(createJsonResponse({ registration_allowed: true }));
    vi.stubGlobal("window", { location: { port: "5173" } });
    const storage = new Map<string, string>();
    storage.set(
      MOBILE_PDF_BACKEND_ORIGIN_STORAGE_KEY,
      "http://192.168.0.101:8000/",
    );

    initializeMobilePdfAuthFromStorage({
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    });

    await checkRegistrationStatus();

    expect(fetchSpy).toHaveBeenCalledWith("/api/auth/registration-status", {
      headers: expect.any(Headers),
    });
    expect(authService.getBaseUrl()).toBe("");
  });

  it("stores native mobile PDF tokens without mutating the account registry", async () => {
    const storage = new Map<string, string>();
    storage.set(
      ACCOUNT_REGISTRY_STORAGE_KEY,
      JSON.stringify({
        version: 1,
        activeAccountId: "acct-existing",
        accounts: [
          {
            id: "acct-existing",
            email: "user@example.com",
            backendBaseUrl: "https://app.example.com",
            status: "active",
          },
        ],
        tokensByAccountId: {},
        migratedLegacy: true,
      }),
    );
    const storageLike = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value),
      removeItem: (key: string) => storage.delete(key),
    };

    await applyMobilePdfAuthToken({
      accessToken: "fresh-token",
      baseUrl: "http://192.168.0.101:8000/",
      expiresIn: 3600,
      storage: storageLike,
    });

    const registry = JSON.parse(
      storage.get(ACCOUNT_REGISTRY_STORAGE_KEY) || "{}",
    );
    expect(registry.activeAccountId).toBe("acct-existing");
    expect(registry.accounts).toEqual([
      expect.objectContaining({ email: "user@example.com" }),
    ]);
    expect(registry.tokensByAccountId).toEqual({});
    expect(storage.get(LEGACY_ACCESS_TOKEN_KEY)).toBe("fresh-token");
    expect(Number(storage.get(LEGACY_TOKEN_EXPIRY_KEY))).toBeGreaterThan(
      Date.now(),
    );
  });
});
