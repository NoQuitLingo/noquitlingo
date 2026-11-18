import { describe, expect, it, vi } from "vitest";
import { parseJSONSSEStream } from "./sseParser";

function response(text: string, buffered: boolean): Response {
  return buffered
    ? ({
        arrayBuffer: async () => new TextEncoder().encode(text).buffer,
      } as Response)
    : new Response(text);
}

describe.each([false, true])(
  "JSON SSE completion (buffered=%s)",
  (buffered) => {
    it("retains partial text and reports one quota failure even when a done event follows", async () => {
      const onChunk = vi.fn(),
        onError = vi.fn(),
        onDone = vi.fn();
      await parseJSONSSEStream(
        response(
          'data: {"type":"chunk","content":"Useful text"}\n\ndata: {"type":"error","code":"usage.quota_exhausted"}\n\ndata: {"type":"done"}\n\n',
          buffered,
        ),
        { onChunk, onError, onDone },
      );
      expect(onChunk).toHaveBeenCalledWith("Useful text");
      expect(onError).toHaveBeenCalledOnce();
      expect(onError.mock.calls[0][0]).toMatchObject({
        code: "usage.quota_exhausted",
      });
      expect(onDone).not.toHaveBeenCalled();
    });

    it("does not treat an interrupted stream as a completed result", async () => {
      const onDone = vi.fn();
      await parseJSONSSEStream(
        response('data: {"type":"chunk","content":"Unfinished"}\n\n', buffered),
        { onDone },
      );
      expect(onDone).not.toHaveBeenCalled();
    });
  },
);
