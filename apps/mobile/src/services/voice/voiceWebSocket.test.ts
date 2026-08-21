import { beforeEach, describe, expect, it, vi } from "vitest";

const harness = vi.hoisted(() => ({
  getAccessToken: vi.fn<() => Promise<string | null>>(),
}));

vi.mock("@lumoralingo/api", () => ({
  authService: { getAccessToken: harness.getAccessToken },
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
  });

  it("resolves an authenticated backend WebSocket URL", async () => {
    harness.getAccessToken.mockResolvedValue("token with spaces");

    const value = await resolveAuthenticatedVoiceWebSocketUrl(
      "/api/voice/conversation/ws",
    );
    const url = new URL(value);

    expect(url.protocol).toBe("wss:");
    expect(url.host).toBe("api.example.test");
    expect(url.pathname).toBe("/api/voice/conversation/ws");
    expect(url.searchParams.get("token")).toBe("token with spaces");
  });

  it("fails closed when no access token is available", async () => {
    harness.getAccessToken.mockResolvedValue("  ");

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
