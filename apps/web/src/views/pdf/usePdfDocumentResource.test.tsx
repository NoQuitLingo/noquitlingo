// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const loaderMocks = vi.hoisted(() => ({
  loadPdfDocument: vi.fn(),
  destroyPdfDocument: vi.fn(async () => undefined),
}));

vi.mock("./pdfDocumentLoader", () => loaderMocks);

import { usePdfDocumentResource } from "./usePdfDocumentResource";

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
};

const createDocument = (numPages: number) => ({
  numPages,
  getPage: vi.fn(),
});

describe("usePdfDocumentResource", () => {
  beforeEach(() => {
    loaderMocks.loadPdfDocument.mockReset();
    loaderMocks.destroyPdfDocument.mockReset();
    loaderMocks.destroyPdfDocument.mockResolvedValue(undefined);
  });

  it("loads the current source and destroys it on unmount", async () => {
    const documentProxy = createDocument(3);
    const loadPolicy = {
      version: 1 as const,
      mode: "verified_flat_direct" as const,
      page_count: 3,
    };
    loaderMocks.loadPdfDocument.mockResolvedValue(documentProxy);

    const { result, unmount } = renderHook(() =>
      usePdfDocumentResource({
        sourceId: "pdf:book:0",
        documentAssetPath: "document",
        documentRevision: `sha256:${"a".repeat(64)}`,
        loadPolicy,
      }),
    );

    await waitFor(() => expect(result.current.pdfDocument).toBe(documentProxy));
    expect(loaderMocks.loadPdfDocument).toHaveBeenCalledWith(
      "pdf:book:0",
      "document",
      expect.objectContaining({
        signal: expect.any(AbortSignal),
        documentRevision: `sha256:${"a".repeat(64)}`,
        loadPolicy,
      }),
    );

    unmount();

    await waitFor(() =>
      expect(loaderMocks.destroyPdfDocument).toHaveBeenCalledWith(
        documentProxy,
      ),
    );
  });

  it("destroys a stale late result instead of publishing it after a source switch", async () => {
    const firstLoad = deferred<ReturnType<typeof createDocument>>();
    const secondDocument = createDocument(5);
    const signals: AbortSignal[] = [];
    loaderMocks.loadPdfDocument.mockImplementation(
      (
        sourceId: string,
        _assetPath: string,
        options: { signal: AbortSignal },
      ) => {
        signals.push(options.signal);
        return sourceId === "pdf:first:0"
          ? firstLoad.promise
          : Promise.resolve(secondDocument);
      },
    );

    const { result, rerender } = renderHook(
      ({ sourceId }) =>
        usePdfDocumentResource({
          sourceId,
          documentAssetPath: "document",
        }),
      { initialProps: { sourceId: "pdf:first:0" } },
    );

    rerender({ sourceId: "pdf:second:0" });
    await waitFor(() =>
      expect(result.current.pdfDocument).toBe(secondDocument),
    );
    expect(signals[0]?.aborted).toBe(true);

    const staleDocument = createDocument(2);
    await act(async () => {
      firstLoad.resolve(staleDocument);
      await firstLoad.promise;
    });

    await waitFor(() =>
      expect(loaderMocks.destroyPdfDocument).toHaveBeenCalledWith(
        staleDocument,
      ),
    );
    expect(result.current.pdfDocument).toBe(secondDocument);
  });
});
