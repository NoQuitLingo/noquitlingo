import { describe, expect, it } from "vitest";
import {
  appendWsToken,
  buildVoiceWsUrl,
  resolveApiUrl,
  resolveAuthedWsUrl,
  resolveWsUrl,
} from "../backendEndpoint";

describe("backendEndpoint", () => {
  it("builds ws url from configured backend", () => {
    expect(buildVoiceWsUrl("https://demo.example.com")).toBe(
      "wss://demo.example.com/api/voice/conversation/ws",
    );
  });

  it("resolves api and ws paths using override settings", () => {
    const storage = {
      getItem: () =>
        JSON.stringify({
          backendOverrideEnabled: true,
          backendBaseUrl: "https://demo.example.com/",
        }),
    };

    expect(resolveApiUrl("/api/health", storage)).toBe(
      "https://demo.example.com/api/health",
    );
    expect(resolveWsUrl("/api/voice-lab/deepgram/live-stt", storage)).toBe(
      "wss://demo.example.com/api/voice-lab/deepgram/live-stt",
    );
  });

  it("prefers active account backend over override settings", () => {
    const storage = {
      getItem: (key: string) => {
        if (key === "auth_account_registry_v1") {
          return JSON.stringify({
            version: 1,
            activeAccountId: "acct-1",
            migratedLegacy: true,
            accounts: [
              {
                id: "acct-1",
                email: "demo@test.com",
                backendBaseUrl: "https://account.example.com",
                status: "active",
                createdAt: "2026-04-08T00:00:00.000Z",
                lastUsedAt: "2026-04-08T00:00:00.000Z",
              },
            ],
            tokensByAccountId: {},
          });
        }
        if (key === "user_settings") {
          return JSON.stringify({
            backendOverrideEnabled: true,
            backendBaseUrl: "https://override.example.com",
          });
        }
        return null;
      },
      setItem: () => {},
      removeItem: () => {},
    };

    expect(resolveApiUrl("/api/health", storage)).toBe(
      "https://account.example.com/api/health",
    );
  });

  it("appends websocket token preserving existing query", () => {
    expect(
      appendWsToken("wss://demo.example.com/api/voice/conversation/ws", "abc"),
    ).toBe("wss://demo.example.com/api/voice/conversation/ws?token=abc");
    expect(
      appendWsToken(
        "wss://demo.example.com/api/voice-lab/deepgram/live-stt?model=nova-3",
        "abc",
      ),
    ).toBe(
      "wss://demo.example.com/api/voice-lab/deepgram/live-stt?model=nova-3&token=abc",
    );
  });

  it("builds authed websocket url from configured backend", () => {
    const storage = {
      getItem: () =>
        JSON.stringify({
          backendOverrideEnabled: true,
          backendBaseUrl: "https://demo.example.com/",
        }),
    };

    expect(
      resolveAuthedWsUrl("/api/voice/conversation/ws", "abc", storage),
    ).toBe("wss://demo.example.com/api/voice/conversation/ws?token=abc");
  });
});
