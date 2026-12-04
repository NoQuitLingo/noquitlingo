import { afterEach, describe, expect, it, vi } from "vitest";
import { authService } from "@lumoralingo/api";
import {
  checkRegistrationStatus,
  initializeAuthBaseUrlFromSettings,
  initializeAuthBaseUrlFromStorage,
} from "../auth";
import { getRuntimeOrigin } from "../../utils/runtimeOrigin";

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

    const origin = initializeAuthBaseUrlFromSettings({
      backendOverrideEnabled: true,
      backendBaseUrl: "https://demo.example.com/",
    });

    await checkRegistrationStatus({
      origin,
      signal: new AbortController().signal,
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://demo.example.com/api/auth/registration-status",
      expect.objectContaining({ credentials: "omit" }),
    );
    expect(authService.getBaseUrl()).toBe("https://demo.example.com");
  });

  it("falls back to same-origin auth endpoints when override is disabled", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(createJsonResponse({ registration_allowed: true }));

    const baseUrl = initializeAuthBaseUrlFromSettings({
      backendOverrideEnabled: false,
      backendBaseUrl: "https://demo.example.com",
    });
    const runtimeOrigin = getRuntimeOrigin();

    await checkRegistrationStatus({
      origin: baseUrl || runtimeOrigin,
      signal: new AbortController().signal,
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      `${runtimeOrigin}/api/auth/registration-status`,
      expect.objectContaining({ credentials: "omit" }),
    );
    expect(authService.getBaseUrl()).toBe("");
  });

  it("loads auth base url from persisted settings", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(createJsonResponse({ registration_allowed: true }));

    const origin = initializeAuthBaseUrlFromStorage({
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

    await checkRegistrationStatus({
      origin,
      signal: new AbortController().signal,
    });

    expect(fetchSpy).toHaveBeenCalledWith(
      "https://persisted.example.com/api/auth/registration-status",
      expect.objectContaining({ credentials: "omit" }),
    );
    expect(authService.getBaseUrl()).toBe("https://persisted.example.com");
  });
});
