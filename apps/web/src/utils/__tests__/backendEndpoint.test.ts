import { describe, expect, it } from "vitest";
import {
  buildVoiceWsUrl,
  resolveApiUrl,
  resolveWsUrl,
} from "../backendEndpoint";

describe("backendEndpoint", () => {
  it("builds ws url from configured backend", () => {
    expect(buildVoiceWsUrl("https://demo.example.com")).toBe(
      "wss://demo.example.com/ws/voice",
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
});
