import type { ContentOcrResponse } from "@lumoralingo/api";

/** Disk owns visited pages. The native scroll renderer retains at most five
 * nearby OCR projections; large books must not accumulate an in-memory copy. */
export function retainOcrPages(
  previous: Record<number, ContentOcrResponse>,
  center: number,
  response?: ContentOcrResponse,
): Record<number, ContentOcrResponse> {
  const entries = Object.entries(previous).filter(
    ([key]) => Math.abs(Number(key) - center) <= 2,
  );
  if (!response && entries.length === Object.keys(previous).length)
    return previous;
  const next = Object.fromEntries(entries);
  if (response) next[center] = response;
  return next;
}

export function waitForOcrPoll(
  signal: AbortSignal,
  milliseconds = 1500,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      const error = new Error("OCR polling cancelled");
      error.name = "AbortError";
      reject(error);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener("abort", abort);
      resolve();
    }, milliseconds);
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
  });
}
