import { runWithRequestDeadline } from "@lumoralingo/api";
import {
  projectPdfTextWindow,
  type PdfManifestTextLayer,
} from "../clientCache/resources/pdfManifest";
import { utf8ByteLength } from "../clientCache/identity";

export const PDF_TEXT_WINDOW_LIMITS = Object.freeze({
  maxRequests: 2,
  maxPages: 24,
  maxBytes: 4 * 1024 * 1024,
  maxPageBytes: 512 * 1024,
  maxResponseBytes: 4 * 1024 * 1024,
  timeoutMs: 15_000,
});
type TextPage = PdfManifestTextLayer["pages"][number];
interface Snapshot {
  pages: TextPage[];
  error: unknown | null;
}

/** One immutable document lifetime. Only native text lives here, never progress,
 * annotations, OCR jobs or network credentials. Cancellation and limits belong
 * to the owner so changing the viewport cannot leave unlimited orphan work. */
export function createPdfTextWindows(options: {
  sourceId: string;
  revision: string;
  pageCount: number;
  initialPages?: TextPage[];
  request: (window: {
    minPage: number;
    maxPage: number;
    signal: AbortSignal;
  }) => Promise<unknown>;
  onFailure: (error: unknown, currentWindow: boolean) => void;
}) {
  const identity = Object.freeze({
    sourceId: options.sourceId,
    revision: options.revision,
    pageCount: options.pageCount,
  });
  const pages = new Map<number, { page: TextPage | null; bytes: number }>();
  const flights = new Map<string, AbortController>();
  const failures = new Map<string, unknown>();
  const listeners = new Set<() => void>();
  let alive = true;
  let currentKey = "";
  let currentPage = 0;
  let snapshot: Snapshot = { pages: [], error: null };
  const publish = () => {
    if (!alive) return;
    snapshot = {
      pages: [...pages.values()]
        .flatMap(({ page }) => (page ? [page] : []))
        .sort((a, b) => a.page_index - b.page_index),
      error: failures.get(currentKey) ?? null,
    };
    listeners.forEach((listener) => {
      try {
        listener();
      } catch {
        /* Other views still receive the snapshot. */
      }
    });
  };
  const prune = () => {
    let bytes = [...pages.values()].reduce((sum, row) => sum + row.bytes, 0);
    for (const [index, row] of pages) {
      if (
        pages.size <= PDF_TEXT_WINDOW_LIMITS.maxPages &&
        bytes <= PDF_TEXT_WINDOW_LIMITS.maxBytes
      )
        break;
      // Three current pages fit into the global budget by construction.
      if (Math.abs(index - currentPage) <= 1) continue;
      pages.delete(index);
      bytes -= row.bytes;
    }
  };
  const select = (pageIndex: number) => {
    if (
      !alive ||
      !Number.isSafeInteger(pageIndex) ||
      pageIndex < 0 ||
      pageIndex >= identity.pageCount
    )
      return;
    currentPage = pageIndex;
    const minPage = Math.max(0, pageIndex - 1);
    const maxPage = Math.min(identity.pageCount - 1, pageIndex + 1);
    const key = `${minPage}:${maxPage}`;
    const changed = currentKey !== key;
    currentKey = key;
    const wanted = Array.from(
      { length: maxPage - minPage + 1 },
      (_, offset) => minPage + offset,
    );
    for (const index of wanted) {
      const value = pages.get(index);
      if (value) {
        pages.delete(index);
        pages.set(index, value);
      }
    }
    if (changed) publish();
    if (
      wanted.every((index) => pages.has(index)) ||
      flights.has(key) ||
      failures.has(key)
    )
      return;
    while (flights.size >= PDF_TEXT_WINDOW_LIMITS.maxRequests) {
      const [oldKey, controller] = flights.entries().next().value!;
      flights.delete(oldKey);
      controller.abort();
    }
    const controller = new AbortController();
    flights.set(key, controller);
    void runWithRequestDeadline(
      async (signal) => {
        const result = await options.request({ minPage, maxPage, signal });
        if (signal.aborted || !alive || flights.get(key) !== controller) return;
        const projected = projectPdfTextWindow(result, {
          ...identity,
          minPage,
          maxPage,
        });
        const additions = new Map(
          projected.map((page) => {
            const bytes = utf8ByteLength(JSON.stringify(page));
            if (bytes > PDF_TEXT_WINDOW_LIMITS.maxPageBytes)
              throw new Error("PDF text page exceeds its budget");
            return [page.page_index, { page, bytes }] as const;
          }),
        );
        for (const index of wanted) {
          pages.delete(index);
          pages.set(index, additions.get(index) ?? { page: null, bytes: 0 });
        }
        failures.delete(key);
        prune();
        publish();
      },
      PDF_TEXT_WINDOW_LIMITS.timeoutMs,
      controller.signal,
    )
      .catch((error: unknown) => {
        if (
          !alive ||
          controller.signal.aborted ||
          flights.get(key) !== controller
        )
          return;
        failures.set(key, error);
        while (failures.size > PDF_TEXT_WINDOW_LIMITS.maxPages)
          failures.delete(failures.keys().next().value!);
        publish();
        try {
          options.onFailure(error, key === currentKey);
        } catch {
          /* The failed window remains explicitly retryable. */
        }
      })
      .finally(() => {
        if (flights.get(key) === controller) flights.delete(key);
      });
  };
  for (const page of options.initialPages ?? []) {
    if (
      !Number.isSafeInteger(page.page_index) ||
      page.page_index < 0 ||
      page.page_index >= identity.pageCount
    )
      continue;
    const bytes = utf8ByteLength(JSON.stringify(page));
    if (bytes <= PDF_TEXT_WINDOW_LIMITS.maxPageBytes)
      pages.set(page.page_index, { page, bytes });
    prune();
  }
  publish();
  return {
    select,
    getSnapshot: () => snapshot,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    retry() {
      failures.delete(currentKey);
      select(currentPage);
    },
    dispose() {
      alive = false;
      for (const controller of flights.values()) controller.abort();
      flights.clear();
      pages.clear();
      failures.clear();
      listeners.clear();
    },
  };
}
