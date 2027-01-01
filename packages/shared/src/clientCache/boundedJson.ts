import { CacheReadError } from "./errors";

/** Bound decoded HTTP bytes even when Content-Length is absent or dishonest.
 * Use a streaming transport on Native; buffering an unbounded body first is
 * not an acceptable fallback for a bounded resource. Deadline is caller-owned. */
export async function readBoundedCacheJson(
  response: Response,
  signal: AbortSignal,
  maxBytes: number,
): Promise<unknown> {
  if (Number(response.headers.get("Content-Length")) > maxBytes) {
    void response.body?.cancel().catch(() => {});
    throw new CacheReadError("invalid-response", "body-too-large");
  }
  const reader = response.body?.getReader?.();
  if (!reader) throw new CacheReadError("invalid-response", "missing-reader");
  const abort = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener("abort", abort, { once: true });
  let complete = false;
  try {
    const decoder = new TextDecoder("utf-8", { fatal: true });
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
        throw new CacheReadError("invalid-response", "body-too-large");
      parts.push(decoder.decode(chunk.value, { stream: true }));
    }
    if (signal.aborted) throw new CacheReadError("obsolete");
    parts.push(decoder.decode());
    try {
      return JSON.parse(parts.join(""));
    } catch {
      throw new CacheReadError("invalid-response", "invalid-json");
    }
  } finally {
    signal.removeEventListener("abort", abort);
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
