import { beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  getAccessToken: vi.fn<() => Promise<string | null>>(),
  isTokenExpired: vi.fn<() => Promise<boolean>>(),
  refreshAccessToken: vi.fn<() => Promise<unknown>>(),
}));

vi.mock("@noquitlingo/api", () => ({
  authService: {
    getAccessToken: harness.getAccessToken,
    isTokenExpired: harness.isTokenExpired,
    refreshAccessToken: harness.refreshAccessToken,
  },
}));

vi.mock("../../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://api.example.test/base",
}));

import {
  MobileVoiceAuthenticationError,
  readVoiceBinaryMessage,
  resolveAuthenticatedVoiceWebSocketUrl,
} from "./voiceWebSocket";

describe("mobile voice WebSocket helpers", () => {
  beforeEach(() => {
    harness.getAccessToken.mockReset();
    harness.isTokenExpired.mockReset().mockResolvedValue(false);
    harness.refreshAccessToken.mockReset();
  });

  it("preserves the configured mount path in the WebSocket URL", async () => {
    harness.getAccessToken.mockResolvedValue("token with spaces");

    const value = await resolveAuthenticatedVoiceWebSocketUrl(
      "/api/voice/conversation/ws",
    );
    const url = new URL(value);

    expect(url.protocol).toBe("wss:");
    expect(url.host).toBe("api.example.test");
    expect(url.pathname).toBe("/base/api/voice/conversation/ws");
    expect(url.searchParams.get("token")).toBe("token with spaces");
  });

  it("refreshes an expired token before building the URL", async () => {
    harness.getAccessToken
      .mockResolvedValueOnce("expired-token")
      .mockResolvedValueOnce("fresh-token");
    harness.isTokenExpired.mockResolvedValue(true);
    harness.refreshAccessToken.mockResolvedValue({
      access_token: "fresh-token",
    });

    const value = await resolveAuthenticatedVoiceWebSocketUrl(
      "/api/voice/synthesis/interactive/ws",
    );

    expect(harness.refreshAccessToken).toHaveBeenCalledTimes(1);
    expect(new URL(value).searchParams.get("token")).toBe("fresh-token");
  });

  it("fails closed when no access token is available", async () => {
    harness.getAccessToken.mockResolvedValue("  ");

    await expect(
      resolveAuthenticatedVoiceWebSocketUrl(
        "/api/voice/synthesis/interactive/ws",
      ),
    ).rejects.toBeInstanceOf(MobileVoiceAuthenticationError);
    expect(harness.refreshAccessToken).not.toHaveBeenCalled();
  });

  it("fails closed when an expired token cannot be refreshed", async () => {
    harness.getAccessToken.mockResolvedValue("expired-token");
    harness.isTokenExpired.mockResolvedValue(true);
    harness.refreshAccessToken.mockRejectedValue(new Error("refresh failed"));

    await expect(
      resolveAuthenticatedVoiceWebSocketUrl(
        "/api/voice/synthesis/interactive/ws",
      ),
    ).rejects.toBeInstanceOf(MobileVoiceAuthenticationError);
  });

  it("copies binary views without leaking adjacent bytes", async () => {
    const source = new Uint8Array([1, 2, 3, 4]);
    const result = await readVoiceBinaryMessage(source.subarray(1, 3));

    expect(Array.from(new Uint8Array(result ?? new ArrayBuffer(0)))).toEqual([
      2, 3,
    ]);
  });
});
