import type { ContentOcrResponse } from "../../api/comic";
import { getPdfOcrStatus } from "../../api/pdf";

const waitForAbortableDelay = (delayMs: number, signal?: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException("The operation was aborted.", "AbortError"));
      return;
    }
    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("The operation was aborted.", "AbortError"));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, delayMs);
    signal?.addEventListener("abort", onAbort, { once: true });
  });

export const waitForPdfOcrTerminal = async (
  sourceId: string,
  pageIndex: number,
  documentRevision: string,
  options?: {
    signal?: AbortSignal;
    intervalMs?: number;
    onStatus?: (response: ContentOcrResponse) => void;
    onCached?: (response: ContentOcrResponse) => void;
    onExpired?: () => void;
  },
) => {
  let response = await getPdfOcrStatus(sourceId, pageIndex, documentRevision, {
    signal: options?.signal,
    onCached: options?.onCached,
    onExpired: options?.onExpired,
  });
  while (response.status === "queued" || response.status === "scanning") {
    options?.onStatus?.(response);
    await waitForAbortableDelay(options?.intervalMs ?? 1500, options?.signal);
    response = await getPdfOcrStatus(sourceId, pageIndex, documentRevision, {
      signal: options?.signal,
      onExpired: options?.onExpired,
    });
  }
  return response;
};
