import { describe, expect, it, vi } from "vitest";
import { PDF_TEXT_WINDOW_LIMITS } from "@lumoralingo/shared";
import { readPdfWindowResponse } from "./pdfWindowResponse";

describe("PDF native-text response bounds", () => {
  it("decodes UTF-8 split across stream chunks", async () => {
    const bytes = new TextEncoder().encode(JSON.stringify({ text: "中🙂" }));
    const stream = new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(new Uint8Array([byte]));
        controller.close();
      },
    });
    await expect(
      readPdfWindowResponse(new Response(stream), new AbortController().signal),
    ).resolves.toEqual({ text: "中🙂" });
  });
  it.each([undefined, "1"])(
    "cancels excessive bytes even with Content-Length %s",
    async (length) => {
      const cancel = vi.fn();
      const stream = new ReadableStream({
        start(controller) {
          controller.enqueue(
            new Uint8Array(PDF_TEXT_WINDOW_LIMITS.maxResponseBytes + 1),
          );
        },
        cancel,
      });
      await expect(
        readPdfWindowResponse(
          new Response(stream, {
            headers: length ? { "Content-Length": length } : {},
          }),
          new AbortController().signal,
        ),
      ).rejects.toThrow("budget");
      expect(cancel).toHaveBeenCalled();
    },
  );
  it("rejects a declared excessive body without consuming it", async () => {
    const cancel = vi.fn();
    const response = new Response(new ReadableStream({ cancel }), {
      headers: {
        "Content-Length": String(PDF_TEXT_WINDOW_LIMITS.maxResponseBytes + 1),
      },
    });
    await expect(
      readPdfWindowResponse(response, new AbortController().signal),
    ).rejects.toThrow("budget");
    expect(cancel).toHaveBeenCalled();
  });
  it("cancels a stalled body on retirement and never reads a denial body", async () => {
    const cancel = vi.fn();
    const owner = new AbortController();
    const pending = readPdfWindowResponse(
      new Response(new ReadableStream({ cancel })),
      owner.signal,
    );
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });
    owner.abort();
    await rejected;
    expect(cancel).toHaveBeenCalled();
    await expect(
      readPdfWindowResponse(
        new Response("private backend message", { status: 403 }),
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({
      status: 403,
      message: "PDF text request failed",
    });
  });
});
