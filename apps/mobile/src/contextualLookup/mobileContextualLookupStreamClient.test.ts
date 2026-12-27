import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ContextualLookupStreamHandlers,
  ContextualLookupTurnRequest,
} from "@noquitlingo/shared";

import {
  createMobileContextualLookupStreamClient,
  type MobileContextualLookupStreamDependencies,
} from "./mobileContextualLookupStreamClient";

const request = {
  context: {
    version: 1,
    target: { text: "opaque" },
    selection: { sentence: "The rule was opaque." },
    scene: {
      kind: "reading",
      snippets: [{ text: "The rule was opaque." }],
    },
  },
  dictionary_source_ids: [],
  initial_explanation: "",
  history: [],
  question: "What tone does it have?",
} as ContextualLookupTurnRequest;

class FakeEventSource {
  listeners = new Map<string, Array<(event: any) => void>>();
  close = vi.fn();
  removeAllEventListeners = vi.fn(() => this.listeners.clear());

  addEventListener(type: string, listener: (event: any) => void) {
    const current = this.listeners.get(type) || [];
    current.push(listener);
    this.listeners.set(type, current);
  }

  emit(type: string, event: any) {
    for (const listener of [...(this.listeners.get(type) || [])])
      listener(event);
  }
}

function setup(
  overrides: Partial<MobileContextualLookupStreamDependencies> = {},
) {
  const sources: FakeEventSource[] = [];
  const client = createMobileContextualLookupStreamClient({
    createEventSource: () => {
      const source = new FakeEventSource();
      sources.push(source);
      return source;
    },
    getBaseUrl: () => "http://127.0.0.1:8000",
    getCachedOptions: (options) => options,
    authenticateOptions: async (options) => options,
    ...overrides,
  });
  const handlers: ContextualLookupStreamHandlers = {
    onEvent: vi.fn(),
    onTransportError: vi.fn(),
  };
  const cleanup = client.streamTurn(request, handlers);
  return { sources, handlers, cleanup };
}

afterEach(() => vi.useRealTimers());

describe("mobileContextualLookupStreamClient", () => {
  it("retains a native HTTP usage envelope and closes instead of reconnecting", () => {
    const { sources, handlers } = setup();
    sources[0].emit("error", {
      xhrStatus: 429,
      message: JSON.stringify({
        error: "usage.quota_exhausted",
        params: { reset_at: "2026-11-01T00:00:00Z", credential: "private" },
        retryable: true,
      }),
    });
    expect(handlers.onTransportError).toHaveBeenCalledWith({
      code: "usage.quota_exhausted",
      retryable: false,
      params: { reset_at: "2026-11-01T00:00:00Z" },
    });
    expect(sources[0].close).toHaveBeenCalledTimes(1);
    expect(sources).toHaveLength(1);
  });
  it("drains buffered chunks before emitting the unique done", () => {
    vi.useFakeTimers();
    const { sources, handlers } = setup();

    sources[0].emit("message", {
      data: JSON.stringify({ type: "chunk", content: "a".repeat(70) }),
    });
    sources[0].emit("message", {
      data: JSON.stringify({ type: "done" }),
    });

    expect(handlers.onEvent).not.toHaveBeenCalled();
    vi.advanceTimersByTime(30);
    expect(handlers.onEvent).toHaveBeenNthCalledWith(1, {
      type: "chunk",
      content: "a".repeat(70),
    });
    expect(handlers.onEvent).toHaveBeenNthCalledWith(2, { type: "done" });

    vi.advanceTimersByTime(30);
    expect(handlers.onEvent).toHaveBeenCalledTimes(2);
  });

  it("flushes partial text before preserving server error semantics", () => {
    const { sources, handlers } = setup();
    sources[0].emit("message", {
      data: JSON.stringify({ type: "chunk", content: "partial" }),
    });
    sources[0].emit("message", {
      data: JSON.stringify({
        type: "error",
        code: "provider_unavailable",
        message: "Unavailable",
        retryable: false,
      }),
    });
    sources[0].emit("message", {
      data: JSON.stringify({ type: "done" }),
    });

    expect(handlers.onEvent).toHaveBeenNthCalledWith(1, {
      type: "chunk",
      content: "partial",
    });
    expect(handlers.onEvent).toHaveBeenNthCalledWith(2, {
      type: "error",
      code: "provider_unavailable",
      message: "Unavailable",
      retryable: false,
    });
    expect(handlers.onEvent).toHaveBeenNthCalledWith(3, { type: "done" });
    expect(handlers.onTransportError).not.toHaveBeenCalled();
  });

  it("preserves a consent denial as a non-retryable stream result", () => {
    const { sources, handlers } = setup();
    const denial = {
      type: "error",
      code: "ai.consent.required",
      message: "AI permission is required.",
      retryable: false,
    };
    sources[0].emit("message", { data: JSON.stringify(denial) });

    expect(handlers.onEvent).toHaveBeenCalledWith(denial);
    expect(handlers.onTransportError).not.toHaveBeenCalled();
  });

  it.each([
    [404, "feature_unavailable", false],
    [401, "invalid_request", false],
    [422, "invalid_request", false],
    [503, "upstream_error", true],
    [0, "network_error", true],
  ])("maps native SSE HTTP status %s", (status, code, retryable) => {
    const { sources, handlers } = setup();
    sources[0].emit("error", { type: "error", xhrStatus: status });

    expect(handlers.onTransportError).toHaveBeenCalledWith(
      expect.objectContaining({ code, retryable }),
    );
  });

  it("maps malformed records and close-before-done to protocol errors", () => {
    const malformed = setup();
    malformed.sources[0].emit("message", { data: "not-json" });
    expect(malformed.handlers.onTransportError).toHaveBeenCalledWith(
      expect.objectContaining({ code: "protocol_error" }),
    );

    const earlyClose = setup();
    earlyClose.sources[0].emit("close", { type: "close" });
    expect(earlyClose.handlers.onTransportError).toHaveBeenCalledWith(
      expect.objectContaining({ code: "protocol_error" }),
    );
  });

  it("returns cleanup before auth resolves and never creates EventSource afterward", async () => {
    let resolveAuth!: (value: Record<string, unknown>) => void;
    const authenticateOptions = vi.fn(
      () =>
        new Promise<any>((resolve) => {
          resolveAuth = resolve;
        }),
    );
    const createEventSource = vi.fn(() => new FakeEventSource());
    const { cleanup, handlers } = setup({
      getCachedOptions: () => null,
      authenticateOptions,
      createEventSource,
    });

    cleanup();
    resolveAuth({ headers: {} });
    await Promise.resolve();
    await Promise.resolve();

    expect(createEventSource).not.toHaveBeenCalled();
    expect(handlers.onTransportError).not.toHaveBeenCalled();
  });

  it("closes listeners and transport on explicit cleanup", () => {
    const { sources, cleanup, handlers } = setup();
    const source = sources[0];
    cleanup();

    expect(source.removeAllEventListeners).toHaveBeenCalledTimes(1);
    expect(source.close).toHaveBeenCalledTimes(1);
    source.emit("close", {});
    expect(handlers.onTransportError).not.toHaveBeenCalled();
  });
});
