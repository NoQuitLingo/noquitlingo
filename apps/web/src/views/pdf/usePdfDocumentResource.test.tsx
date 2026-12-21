// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const loaderMocks = vi.hoisted(() => ({
  loadPdfDocument: vi.fn(),
  destroyPdfDocument: vi.fn(async () => undefined),
}));

vi.mock("./pdfDocumentLoader", () => loaderMocks);

import { usePdfDocumentResource } from "./usePdfDocumentResource";
import { usePdfConnection } from "./usePdfPages";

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

  it("passes the exact delivery hint and retires its document when the hint changes", async () => {
    const document = createDocument(1);
    loaderMocks.loadPdfDocument.mockResolvedValue(document);
    const revision = `sha256:${"a".repeat(64)}`;
    const hint = `/api/content/delivery/pdf/17?${new URLSearchParams({ revision })}`;
    const { result, rerender, unmount } = renderHook(
      ({ deliveryUrl }: { deliveryUrl: string | undefined }) =>
        usePdfDocumentResource({
          sourceId: "pdf:book:0",
          documentAssetPath: "document",
          documentRevision: revision,
          deliveryUrl,
        }),
      { initialProps: { deliveryUrl: hint as string | undefined } },
    );
    await waitFor(() => expect(result.current.pdfDocument).toBe(document));
    expect(loaderMocks.loadPdfDocument).toHaveBeenLastCalledWith(
      "pdf:book:0",
      "document",
      expect.objectContaining({ deliveryUrl: hint }),
    );
    const signal = loaderMocks.loadPdfDocument.mock.calls[0][2]
      .signal as AbortSignal;
    rerender({ deliveryUrl: hint });
    expect(loaderMocks.loadPdfDocument).toHaveBeenCalledOnce();
    rerender({ deliveryUrl: undefined });
    expect(signal.aborted).toBe(true);
    await waitFor(() =>
      expect(loaderMocks.loadPdfDocument).toHaveBeenCalledTimes(2),
    );
    expect(loaderMocks.destroyPdfDocument).toHaveBeenCalledWith(document);
    unmount();
  });

  it("retains the canvas document when a refreshed tree proof has the same value", async () => {
    const document = createDocument(1);
    loaderMocks.loadPdfDocument.mockResolvedValue(document);
    const policy = {
      version: 2 as const,
      mode: "verified_tree_direct" as const,
      page_count: 1,
      root: {
        ref: [2, 0] as [number, number],
        count: 1,
        kids: [{ ref: [3, 0] as [number, number], count: 1 }],
      },
    };
    const { result, rerender } = renderHook(
      ({ loadPolicy }) =>
        usePdfDocumentResource({
          sourceId: "pdf:book:0",
          documentAssetPath: "document",
          documentRevision: `sha256:${"a".repeat(64)}`,
          loadPolicy,
        }),
      { initialProps: { loadPolicy: policy } },
    );
    await waitFor(() => expect(result.current.pdfDocument).toBe(document));
    rerender({ loadPolicy: structuredClone(policy) });
    expect(result.current.pdfDocument).toBe(document);
    expect(loaderMocks.loadPdfDocument).toHaveBeenCalledOnce();
    expect(loaderMocks.destroyPdfDocument).not.toHaveBeenCalled();
    rerender({
      loadPolicy: { ...policy, root: { ...policy.root, ref: [9, 0] } },
    });
    await waitFor(() =>
      expect(loaderMocks.loadPdfDocument).toHaveBeenCalledTimes(2),
    );
    expect(loaderMocks.destroyPdfDocument).toHaveBeenCalledWith(document);
  });

  it("withdraws the previous account's document immediately even for the same source and revision", async () => {
    const first = createDocument(2);
    const second = deferred<ReturnType<typeof createDocument>>();
    loaderMocks.loadPdfDocument
      .mockResolvedValueOnce(first)
      .mockReturnValueOnce(second.promise);
    const { result, rerender } = renderHook(
      ({ scopeKey }) =>
        usePdfDocumentResource({
          sourceId: "pdf:book:0",
          documentAssetPath: "document",
          documentRevision: `sha256:${"a".repeat(64)}`,
          scopeKey,
        }),
      { initialProps: { scopeKey: "alice" } },
    );
    await waitFor(() => expect(result.current.pdfDocument).toBe(first));
    rerender({ scopeKey: "bob" });
    expect(result.current.pdfDocument).toBeNull();
    await waitFor(() =>
      expect(loaderMocks.destroyPdfDocument).toHaveBeenCalledWith(first),
    );
    const next = createDocument(2);
    await act(async () => {
      second.resolve(next);
      await second.promise;
    });
    expect(result.current.pdfDocument).toBe(next);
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

  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
    [404, "not-found"],
    [410, "not-found"],
    [503, null],
  ])(
    "reports asset status %s without exposing raw errors",
    async (status, reason) => {
      const onAccessDenied = vi.fn();
      loaderMocks.loadPdfDocument.mockRejectedValue({
        status,
        message: "private asset URL and provider diagnostics",
      });
      const { result } = renderHook(() =>
        usePdfDocumentResource({
          sourceId: "pdf:book:0",
          documentAssetPath: "document",
          onAccessDenied,
        }),
      );
      await waitFor(() =>
        expect(result.current.pdfLoadError).toBe("PDF rendering unavailable."),
      );
      if (reason)
        expect(onAccessDenied).toHaveBeenCalledExactlyOnceWith(reason);
      else expect(onAccessDenied).not.toHaveBeenCalled();
    },
  );

  it("gives a failed reconnect one delayed open, cancelled by disconnect or denial", async () => {
    vi.useFakeTimers();
    try {
      const load = loaderMocks.loadPdfDocument.mockRejectedValue({
        status: 503,
      });
      const { result, rerender } = renderHook(
        (path: string) => {
          const connection = usePdfConnection("alice/book");
          return usePdfDocumentResource({
            sourceId: "pdf:book:0",
            documentAssetPath: path,
            offline: connection.offline,
            retryGeneration: connection.generation,
            takeReconnectRetry: connection.takeReconnectRetry,
          });
        },
        { initialProps: "document" },
      );
      const network = (type: "offline" | "online") =>
        act(async () => {
          window.dispatchEvent(new Event(type));
        });
      const advance = () =>
        act(async () => {
          await vi.advanceTimersByTimeAsync(5000);
        });

      await advance();
      expect(load).toHaveBeenCalledTimes(1);
      await network("online");
      expect(result.current.documentUnreachable).toBe(true);
      expect(load).toHaveBeenCalledTimes(2);
      await advance();
      await advance();
      expect(load).toHaveBeenCalledTimes(3);

      await network("online");
      await network("offline");
      await advance();
      expect(load).toHaveBeenCalledTimes(4);

      load.mockRejectedValueOnce({ status: 403 });
      await network("online");
      await advance();
      expect(result.current.documentDenied).toBe(true);
      expect(load).toHaveBeenCalledTimes(5);

      load.mockResolvedValueOnce(createDocument(2));
      await network("online");
      expect(result.current.pdfDocument).not.toBeNull();
      rerender("replacement");
      await advance();
      expect(result.current.documentUnreachable).toBe(true);
      expect(load).toHaveBeenCalledTimes(7);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not reopen a local-only document on disconnect after recovery", async () => {
    const document = createDocument(1);
    loaderMocks.loadPdfDocument.mockResolvedValue(document);
    const { result } = renderHook(() => {
      const connection = usePdfConnection("local/book");
      return usePdfDocumentResource({
        sourceId: "pdf:book:0",
        documentAssetPath: "document",
        offline: false,
        retryGeneration: connection.generation,
        takeReconnectRetry: connection.takeReconnectRetry,
      });
    });
    await act(async () => {
      window.dispatchEvent(new Event("online"));
    });
    expect(result.current.pdfDocument).toBe(document);
    loaderMocks.loadPdfDocument.mockClear();
    await act(async () => {
      window.dispatchEvent(new Event("offline"));
    });
    expect(loaderMocks.loadPdfDocument).not.toHaveBeenCalled();
    expect(result.current.pdfDocument).toBe(document);
  });

  it("ignores an old account's late asset denial after scope changes", async () => {
    const firstLoad = deferred<ReturnType<typeof createDocument>>();
    const secondDocument = createDocument(2);
    const onAccessDenied = vi.fn();
    loaderMocks.loadPdfDocument
      .mockReturnValueOnce(firstLoad.promise)
      .mockResolvedValueOnce(secondDocument);
    const { result, rerender } = renderHook(
      ({ scopeKey }) =>
        usePdfDocumentResource({
          sourceId: "pdf:book:0",
          documentAssetPath: "document",
          scopeKey,
          onAccessDenied,
        }),
      { initialProps: { scopeKey: "alice" } },
    );
    rerender({ scopeKey: "bob" });
    await waitFor(() =>
      expect(result.current.pdfDocument).toBe(secondDocument),
    );
    await act(async () => {
      firstLoad.reject({ status: 403 });
      await firstLoad.promise.catch(() => undefined);
    });
    expect(onAccessDenied).not.toHaveBeenCalled();
    expect(result.current.pdfDocument).toBe(secondDocument);
    expect(result.current.pdfLoadError).toBeNull();
  });
});
