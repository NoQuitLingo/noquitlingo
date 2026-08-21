import { describe, expect, it } from "vitest";
import {
  createBackendResolver,
  normalizeBackendOrigin,
} from "@lumoralingo/shared";

describe("backendEndpointResolver", () => {
  it("normalizes backend origin", () => {
    expect(normalizeBackendOrigin("https://demo.example.com/")).toBe(
      "https://demo.example.com",
    );
  });

  it("normalizes origin and builds api/ws urls", () => {
    const resolver = createBackendResolver("https://demo.example.com/");

    expect(resolver.resolveApiUrl("/api/health")).toBe(
      "https://demo.example.com/api/health",
    );
    expect(resolver.resolveWsUrl("/api/voice/conversation/ws")).toBe(
      "wss://demo.example.com/api/voice/conversation/ws",
    );
  });

  it("detects same-origin backend", () => {
    const resolver = createBackendResolver("http://127.0.0.1:8000");
    expect(resolver.isSameOriginBackend("http://127.0.0.1:8000")).toBe(true);
    expect(resolver.isSameOriginBackend("https://demo.example.com")).toBe(
      false,
    );
  });
});
