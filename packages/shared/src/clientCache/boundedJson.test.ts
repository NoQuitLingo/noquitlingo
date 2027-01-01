import { expect, it, vi } from "vitest";
import { fetchConditionalCacheJson } from "./conditionalJson";

const encoder = new TextEncoder();
const read = (
  response: Response,
  signal = new AbortController().signal,
  maxResponseBytes = 40,
) =>
  fetchConditionalCacheJson({
    signal,
    validators: {},
    request: async () => response,
    project: (value) => value,
    maxResponseBytes,
  });

it("decodes a multibyte character split between chunks", async () => {
  const bytes = encoder.encode(JSON.stringify({ text: "你好" }));
  const response = new Response(
    new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
        controller.close();
      },
    }),
  );
  expect(await read(response)).toMatchObject({
    status: "modified",
    data: { text: "你好" },
  });
});

it("distinguishes a missing stream reader from malformed JSON", async () => {
  await expect(read(new Response(null))).rejects.toMatchObject({
    code: "invalid-response",
    stage: "missing-reader",
  });
  await expect(read(new Response("{"))).rejects.toMatchObject({
    code: "invalid-response",
    stage: "invalid-json",
  });
});

it.each(["missing", "dishonest", "oversize"])(
  "cancels a body whose %s Content-Length cannot protect the byte budget",
  async (kind) => {
    const cancel = vi.fn();
    const response = new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(encoder.encode('"' + "x".repeat(100)));
        },
        cancel,
      }),
      {
        headers:
          kind === "missing"
            ? {}
            : { "Content-Length": kind === "dishonest" ? "1" : "1000" },
      },
    );
    await expect(read(response)).rejects.toMatchObject({
      code: "invalid-response",
      stage: "body-too-large",
    });
    expect(cancel).toHaveBeenCalledOnce();
  },
);

it("does not leave an aborted body reader locked or waiting for another chunk", async () => {
  const cancel = vi.fn();
  const response = new Response(new ReadableStream({ cancel }));
  const controller = new AbortController();
  const pending = read(response, controller.signal);
  const rejected = expect(pending).rejects.toMatchObject({ code: "obsolete" });
  await vi.waitFor(() => expect(response.body?.locked).toBe(true));
  controller.abort();
  await rejected;
  await vi.waitFor(() => expect(response.body?.locked).toBe(false));
  expect(cancel).toHaveBeenCalledOnce();
});

it("bounds a stalled body and rejects malformed UTF-8", async () => {
  await expect(
    read(new Response(new Uint8Array([0xff]))),
  ).rejects.toMatchObject({ code: "invalid-response" });
  vi.useFakeTimers();
  try {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }));
    const rejected = expect(read(response)).rejects.toMatchObject({
      code: "unavailable",
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await rejected;
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body?.locked).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  } finally {
    vi.useRealTimers();
  }
});
