import { PDF_TEXT_WINDOW_LIMITS } from "@noquitlingo/shared/pdf-reader";

/** Bound decoded bytes, not just Content-Length (which may be absent or lie).
 * PDF native text never needs an unbounded JSON allocation. */
export async function readPdfWindowResponse(
  response: Response,
  signal: AbortSignal,
): Promise<unknown> {
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    throw Object.assign(new Error("PDF text request failed"), {
      status: response.status,
    });
  }
  const maxBytes = PDF_TEXT_WINDOW_LIMITS.maxResponseBytes;
  if (Number(response.headers.get("Content-Length")) > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw new Error("PDF text response exceeds its budget");
  }
  const reader = response.body?.getReader();
  if (!reader) throw new Error("PDF text response unavailable");
  const abort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  let complete = false;
  try {
    const decoder = new TextDecoder();
    const parts: string[] = [];
    let bytes = 0;
    while (!signal.aborted) {
      const chunk = await reader.read();
      if (chunk.done) {
        complete = true;
        break;
      }
      bytes += chunk.value.byteLength;
      if (bytes > maxBytes)
        throw new Error("PDF text response exceeds its budget");
      parts.push(decoder.decode(chunk.value, { stream: true }));
    }
    if (signal.aborted)
      throw Object.assign(new Error("PDF text request aborted"), {
        name: "AbortError",
      });
    parts.push(decoder.decode());
    return JSON.parse(parts.join(""));
  } finally {
    signal.removeEventListener("abort", abort);
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
