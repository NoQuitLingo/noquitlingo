import { beforeEach, describe, expect, it, vi } from "vitest";

const apiMocks = vi.hoisted(() => ({ authFetch: vi.fn() }));
vi.mock("@lumoralingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/api")>()),
  authFetch: apiMocks.authFetch,
  contextualLookupApi: { streamFollowUp: vi.fn() },
}));

import {
  prefetchWebExplanation,
  streamWebExplanation,
} from "./webWordExplanationStream";

beforeEach(() => vi.clearAllMocks());

describe("prefetchWebExplanation", () => {
  it.each(["http", "sse"] as const)(
    "propagates a typed %s usage denial to the prefetch owner",
    async (transport) => {
      const failure = {
        code: "usage.quota_exhausted",
        params: { feature: "text_ai", available_actions: ["purchase"] },
      };
      apiMocks.authFetch.mockResolvedValue(
        transport === "http"
          ? Response.json(
              { error: failure.code, params: failure.params },
              { status: 429 },
            )
          : new Response(
              `data: ${JSON.stringify({ type: "error", ...failure })}\n\n`,
            ),
      );
      await expect(
        prefetchWebExplanation({
          text: "opaque",
          sentence: "It was opaque.",
          style: "default",
          learning_language: "en",
          explanation_locale: "zh-CN",
        }),
      ).rejects.toMatchObject({
        code: "usage.quota_exhausted",
        retryable: false,
        params: { feature: "text_ai" },
      });
    },
  );
});

describe("streamWebExplanation", () => {
  it("returns a synchronous cleanup that aborts the underlying fetch", () => {
    let signal: AbortSignal | undefined;
    apiMocks.authFetch.mockImplementation(
      (_path: string, options: RequestInit) => {
        signal = options.signal as AbortSignal;
        return new Promise<Response>(() => undefined);
      },
    );

    const cleanup = streamWebExplanation(
      {
        text: "opaque",
        sentence: "It was opaque.",
        style: "default",
        learning_language: "en",
        explanation_locale: "zh-CN",
      },
      {
        isCurrent: () => true,
        onChunk: vi.fn(),
        onDone: vi.fn(),
        onError: vi.fn(),
      },
    );

    expect(typeof cleanup).toBe("function");
    if (typeof cleanup === "function") cleanup();
    expect(signal?.aborted).toBe(true);
  });

  it("streams text chunks and completes only on done", async () => {
    const encoder = new TextEncoder();
    apiMocks.authFetch.mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            controller.enqueue(
              encoder.encode('data: {"type":"chunk","content":"hello"}\n\n'),
            );
            controller.enqueue(encoder.encode());
            controller.enqueue(encoder.encode('data: {"type":"done"}\n\n'));
            controller.close();
          },
        }),
        { status: 200 },
      ),
    );
    const handlers = {
      isCurrent: () => true,
      onChunk: vi.fn(),
      onDone: vi.fn(),
      onError: vi.fn(),
    };

    streamWebExplanation(
      {
        text: "opaque",
        sentence: "It was opaque.",
        style: "default",
        learning_language: "en",
        explanation_locale: "zh-CN",
      },
      handlers,
    );

    await vi.waitFor(() => expect(handlers.onDone).toHaveBeenCalledTimes(1));
    expect(handlers.onChunk).toHaveBeenCalledWith("hello");
    expect(handlers.onError).not.toHaveBeenCalled();
  });
});
