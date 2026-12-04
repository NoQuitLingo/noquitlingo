import { describe, expect, it, vi } from "vitest";
import type {
  ContextualLookupStreamHandlers,
  ContextualLookupTurnRequest,
} from "@lumoralingo/shared";

import {
  createWebContextualLookupStreamClient,
  createWebFollowUpStreamClient,
} from "./webContextualLookupStreamClient";

const request = {
  learning_language: "en",
  explanation_locale: "zh-CN",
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

function responseFromChunks(chunks: string[], status = 200): Response {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(encoder.encode(chunk));
        controller.close();
      },
    }),
    {
      status,
      headers: { "Content-Type": "text/event-stream" },
    },
  );
}

function handlers() {
  const value: ContextualLookupStreamHandlers = {
    onEvent: vi.fn(),
    onTransportError: vi.fn(),
  };
  return value;
}

describe("webContextualLookupStreamClient", () => {
  it("checks permission again on retry before transmitting the follow-up", async () => {
    const requestStream = vi.fn(async () => responseFromChunks([], 503));
    const confirmUse = vi
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    const client = createWebFollowUpStreamClient(requestStream, confirmUse);
    const first = handlers();
    client.streamTurn(request, first);
    await vi.waitFor(() =>
      expect(first.onTransportError).toHaveBeenCalledWith({
        code: "upstream_error",
        retryable: true,
      }),
    );

    const retry = handlers();
    client.streamTurn(request, retry);
    await vi.waitFor(() =>
      expect(retry.onTransportError).toHaveBeenCalledWith({
        code: "feature_unavailable",
        retryable: false,
      }),
    );
    expect(confirmUse).toHaveBeenCalledTimes(2);
    expect(requestStream).toHaveBeenCalledTimes(1);
  });

  it("preserves a safe quota rejection before a stream opens without retrying", async () => {
    const requestStream = vi.fn(async () =>
      Response.json(
        {
          error: "usage.quota_exhausted",
          params: { reset_at: "2026-11-01T00:00:00Z", provider: "private" },
          retryable: true,
        },
        { status: 429 },
      ),
    );
    const streamHandlers = handlers();
    createWebContextualLookupStreamClient(requestStream).streamTurn(
      request,
      streamHandlers,
    );
    await vi.waitFor(() =>
      expect(streamHandlers.onTransportError).toHaveBeenCalledWith({
        code: "usage.quota_exhausted",
        retryable: false,
        params: {
          reset_at: "2026-11-01T00:00:00Z",
        },
      }),
    );
    expect(requestStream).toHaveBeenCalledTimes(1);
  });
  it("parses events split across arbitrary chunks and completes once", async () => {
    const requestStream = vi.fn(async () =>
      responseFromChunks([
        'data: {"type":"chu',
        'nk","content":"hello"}\r',
        '\n\r\ndata: {"type":"done"}\n\n',
        'data: {"type":"done"}\n\n',
      ]),
    );
    const streamHandlers = handlers();
    const client = createWebContextualLookupStreamClient(requestStream);

    client.streamTurn(request, streamHandlers);

    await vi.waitFor(() => {
      expect(streamHandlers.onEvent).toHaveBeenCalledTimes(2);
    });
    expect(streamHandlers.onEvent).toHaveBeenNthCalledWith(1, {
      type: "chunk",
      content: "hello",
    });
    expect(streamHandlers.onEvent).toHaveBeenNthCalledWith(2, { type: "done" });
    expect(streamHandlers.onTransportError).not.toHaveBeenCalled();
  });

  it("preserves server error code and retryability before the terminal done", async () => {
    const streamHandlers = handlers();
    const client = createWebContextualLookupStreamClient(async () =>
      responseFromChunks([
        'data: {"type":"error","code":"provider_unavailable","message":"Unavailable","retryable":false}\n\n',
        'data: {"type":"done"}\n\n',
      ]),
    );

    client.streamTurn(request, streamHandlers);

    await vi.waitFor(() =>
      expect(streamHandlers.onEvent).toHaveBeenCalledTimes(2),
    );
    expect(streamHandlers.onEvent).toHaveBeenNthCalledWith(1, {
      type: "error",
      code: "provider_unavailable",
      message: "Unavailable",
      retryable: false,
    });
    expect(streamHandlers.onEvent).toHaveBeenNthCalledWith(2, { type: "done" });
  });

  it("maps EOF without done and malformed records to protocol errors", async () => {
    for (const chunks of [
      ['data: {"type":"chunk","content":"partial"}\n\n'],
      ["data: not-json\n\n"],
    ]) {
      const streamHandlers = handlers();
      createWebContextualLookupStreamClient(async () =>
        responseFromChunks(chunks),
      ).streamTurn(request, streamHandlers);

      await vi.waitFor(() =>
        expect(streamHandlers.onTransportError).toHaveBeenCalledWith(
          expect.objectContaining({ code: "protocol_error", retryable: true }),
        ),
      );
    }
  });

  it.each([
    [404, "feature_unavailable", false],
    [401, "invalid_request", false],
    [422, "invalid_request", false],
    [503, "upstream_error", true],
  ])(
    "maps HTTP %s without exposing response content",
    async (status, code, retryable) => {
      const streamHandlers = handlers();
      createWebContextualLookupStreamClient(async () =>
        responseFromChunks([], status),
      ).streamTurn(request, streamHandlers);

      await vi.waitFor(() =>
        expect(streamHandlers.onTransportError).toHaveBeenCalledWith(
          expect.objectContaining({ code, retryable }),
        ),
      );
    },
  );

  it("returns an immediate cleanup that really aborts authentication/fetch", () => {
    let observedSignal: AbortSignal | undefined;
    const requestStream = vi.fn(
      (_request: ContextualLookupTurnRequest, signal: AbortSignal) => {
        observedSignal = signal;
        return new Promise<Response>(() => undefined);
      },
    );
    const streamHandlers = handlers();
    const cleanup = createWebContextualLookupStreamClient(
      requestStream,
    ).streamTurn(request, streamHandlers);

    cleanup();

    expect(observedSignal?.aborted).toBe(true);
    expect(streamHandlers.onTransportError).not.toHaveBeenCalled();
  });

  it("maps thrown fetch failures to retryable network errors", async () => {
    const streamHandlers = handlers();
    createWebContextualLookupStreamClient(async () => {
      throw new Error("secret upstream detail");
    }).streamTurn(request, streamHandlers);

    await vi.waitFor(() =>
      expect(streamHandlers.onTransportError).toHaveBeenCalledWith({
        code: "network_error",
        retryable: true,
      }),
    );
    expect(
      JSON.stringify(vi.mocked(streamHandlers.onTransportError).mock.calls),
    ).not.toContain("secret upstream detail");
  });
});
