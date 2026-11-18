import { describe, expect, it } from "vitest";

import {
  createBackendResolver,
  normalizeBackendOrigin,
  validateBackendOriginInput,
} from "./backendEndpointResolver";

describe("backendEndpointResolver", () => {
  it("normalizes a trusted backend origin", () => {
    expect(normalizeBackendOrigin("https://learn.example.com/")).toBe(
      "https://learn.example.com",
    );
  });

  it("builds API and WebSocket URLs from a normalized origin", () => {
    const resolver = createBackendResolver("https://demo.example.com/");
    expect(resolver.resolveApiUrl("/api/health")).toBe(
      "https://demo.example.com/api/health",
    );
    expect(resolver.resolveWsUrl("/api/voice/conversation/ws")).toBe(
      "wss://demo.example.com/api/voice/conversation/ws",
    );
  });

  it("detects same-origin backends", () => {
    const resolver = createBackendResolver("http://127.0.0.1:8000");
    expect(resolver.isSameOriginBackend("http://127.0.0.1:8000")).toBe(true);
    expect(resolver.isSameOriginBackend("https://demo.example.com")).toBe(
      false,
    );
  });

  it("accepts only an origin from user-entered backend settings", () => {
    expect(validateBackendOriginInput(" https://learn.example.com/ ")).toEqual({
      ok: true,
      origin: "https://learn.example.com",
    });
    expect(validateBackendOriginInput("http://localhost:8000")).toEqual({
      ok: true,
      origin: "http://localhost:8000",
    });
  });

  it.each([
    "https://learn.example.com/api",
    "https://learn.example.com?tenant=reader",
    "https://learn.example.com#login",
    "https://reader:secret@learn.example.com",
    "ftp://learn.example.com",
    "not-a-url",
  ])("rejects non-origin backend input %s", (input) => {
    expect(validateBackendOriginInput(input)).toEqual({
      ok: false,
      reason: "invalid",
    });
  });

  it("distinguishes an empty backend input", () => {
    expect(validateBackendOriginInput("   ")).toEqual({
      ok: false,
      reason: "empty",
    });
  });
});
