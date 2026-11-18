// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type {
  ContentAnnotation,
  PdfAnnotationId,
} from "../../api/contentAnnotations";
import type { PdfTextSelection } from "./PdfJsPage";
import { clearPdfAnnotationApiTestState } from "./pdfAnnotationApiTestAdapter";

const annotationMocks = vi.hoisted(() => ({
  getContentAnnotations: vi.fn(),
  createContentAnnotation: vi.fn(),
  deleteContentAnnotation: vi.fn(),
  subscribeContentAnnotations: vi.fn<
    (sourceId: string, revision: string, listener: () => void) => () => void
  >(() => vi.fn()),
  newPdfAnnotationClientId: vi.fn(() => "8b6fd4ae-f312-4eba-a116-c06f4813f450"),
}));

vi.mock("../../api/contentAnnotations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/contentAnnotations")>()),
  ...annotationMocks,
  ...(
    await import("./pdfAnnotationApiTestAdapter")
  ).createPdfAnnotationApiTestAdapter(annotationMocks),
}));
vi.mock("../../lib/webClientCache", () => {
  const admission = { scope: "pdf-annotation-fixture" };
  const cache = {
    getAdmission: () => admission,
    subscribe: () => vi.fn(),
  };
  return { getWebClientCache: () => cache };
});

import { usePdfAnnotations } from "./usePdfAnnotations";

const CLIENT_ID = "8b6fd4ae-f312-4eba-a116-c06f4813f450";
const DOCUMENT_REVISION = `sha256:${"a".repeat(64)}`;
const REPLACEMENT_REVISION = `sha256:${"b".repeat(64)}`;

const annotation = (
  id: PdfAnnotationId,
  sourceId = "pdf:book:0",
): ContentAnnotation => ({
  id,
  user_id: "user",
  source_type: "pdf",
  source_id: sourceId,
  annotation_type: "highlight",
  document_revision: DOCUMENT_REVISION,
  page_index: 0,
  text: `Highlight ${id}`,
  rects: [{ left: 0.1, top: 0.1, width: 0.25, height: 0.2 }],
  color: "yellow",
  coordinate_space: "page_normalized_top_left_v1",
  page_box: "cropBox",
  page_width: 200,
  page_height: 400,
  page_rotation: 0,
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
});

const selection: PdfTextSelection = {
  pageIndex: 0,
  pageNumber: 1,
  text: "Selected words",
  context: "Selected words in context.",
  rects: [{ left: 40, top: 80, width: 100, height: 160 }],
  menuAnchor: { left: 40, top: 80 },
  viewportWidth: 400,
  viewportHeight: 800,
  pageBox: "cropBox",
  pageX: 10,
  pageY: 20,
  pageWidth: 200,
  pageHeight: 400,
  pageUserUnit: 2,
  pageRotation: 90,
  pdfQuadPoints: [
    { x1: 20, y1: 360, x2: 70, y2: 360, x3: 20, y3: 280, x4: 70, y4: 280 },
  ],
  selector: {
    exact: "Selected words",
    prefix: "Before",
    suffix: "after",
    pageTextHash: "fnv1a32-utf16:12345678",
    startOffset: 7,
    endOffset: 21,
  },
};

const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((nextResolve, nextReject) => {
    resolve = nextResolve;
    reject = nextReject;
  });
  return { promise, resolve, reject };
};

describe("usePdfAnnotations", () => {
  beforeEach(() => {
    clearPdfAnnotationApiTestState();
    annotationMocks.getContentAnnotations.mockReset();
    annotationMocks.createContentAnnotation.mockReset();
    annotationMocks.deleteContentAnnotation.mockReset();
    annotationMocks.subscribeContentAnnotations.mockReset();
    annotationMocks.subscribeContentAnnotations.mockReturnValue(vi.fn());
    annotationMocks.newPdfAnnotationClientId.mockClear();
    annotationMocks.getContentAnnotations.mockResolvedValue({ items: [] });
  });

  it("creates revision-bound PDF-native highlights with normalized fallback geometry", async () => {
    const created = {
      ...annotation(`client:${CLIENT_ID}`),
      client_id: CLIENT_ID,
      status: "pending" as const,
      text: selection.text,
    };
    annotationMocks.createContentAnnotation.mockResolvedValue(created);
    const { result } = renderHook(() =>
      usePdfAnnotations({
        sourceId: "pdf:book:0",
        documentRevision: DOCUMENT_REVISION,
        pageIndex: 0,
        pageWidth: 200,
        pageHeight: 400,
        zoom: 2,
      }),
    );

    await waitFor(() =>
      expect(annotationMocks.getContentAnnotations).toHaveBeenCalledWith(
        "pdf",
        "pdf:book:0",
        DOCUMENT_REVISION,
        { signal: expect.any(AbortSignal), localOnly: false },
      ),
    );
    act(() => result.current.actions.selectText(selection));
    await act(async () => {
      await result.current.actions.createHighlight("yellow");
    });

    expect(annotationMocks.createContentAnnotation).toHaveBeenCalledWith(
      {
        source_type: "pdf",
        source_id: "pdf:book:0",
        annotation_type: "highlight",
        document_revision: DOCUMENT_REVISION,
        page_index: 0,
        text: "Selected words",
        rects: [{ left: 0.1, top: 0.1, width: 0.25, height: 0.2 }],
        color: "yellow",
        coordinate_space: "pdf_user_space_v1",
        page_box: "cropBox",
        page_x: 10,
        page_y: 20,
        page_width: 200,
        page_height: 400,
        page_user_unit: 2,
        page_rotation: 90,
        pdf_quad_points: [
          {
            x1: 20,
            y1: 360,
            x2: 70,
            y2: 360,
            x3: 20,
            y3: 280,
            x4: 70,
            y4: 280,
          },
        ],
        selector: {
          kind: "pdf-text-range",
          exact: "Selected words",
          prefix: "Before",
          suffix: "after",
          page_text_hash: "fnv1a32-utf16:12345678",
          start_offset: 7,
          end_offset: 21,
        },
      },
      CLIENT_ID,
    );
    expect(result.current.data.savedHighlights).toEqual([
      expect.objectContaining({
        id: `client:${CLIENT_ID}`,
        text: selection.text,
      }),
    ]);
    expect(result.current.data.textSelection).toBeNull();
    expect(annotationMocks.getContentAnnotations).toHaveBeenLastCalledWith(
      "pdf",
      "pdf:book:0",
      DOCUMENT_REVISION,
      { signal: expect.any(AbortSignal), localOnly: true },
    );
  });

  it("does not publish a transient highlight before commit and retries the same UUID after failure", async () => {
    const committing = deferred<ContentAnnotation>();
    const created = {
      ...annotation(`client:${CLIENT_ID}`),
      client_id: CLIENT_ID,
      status: "pending" as const,
    };
    annotationMocks.createContentAnnotation
      .mockReturnValueOnce(committing.promise)
      .mockResolvedValueOnce(created);
    const { result } = renderHook(() =>
      usePdfAnnotations({
        sourceId: "pdf:book:0",
        documentRevision: DOCUMENT_REVISION,
        pageIndex: 0,
        pageWidth: 200,
        pageHeight: 400,
        zoom: 2,
      }),
    );
    await waitFor(() =>
      expect(annotationMocks.getContentAnnotations).toHaveBeenCalled(),
    );
    act(() => result.current.actions.selectText(selection));
    let creating!: Promise<void>;
    act(() => {
      creating = result.current.actions.createHighlight("yellow");
    });
    expect(result.current.data.savedHighlights).toEqual([]);
    expect(result.current.data.textSelection).toBe(selection);
    await act(async () => {
      committing.reject(new Error("commit-disk-full"));
      await creating;
    });
    expect(result.current.data.savedHighlights).toEqual([]);
    expect(result.current.data.selectionError).toBe(
      "We couldn't save this highlight. Try again.",
    );
    await act(async () => {
      await result.current.actions.createHighlight("yellow");
    });
    expect(
      annotationMocks.createContentAnnotation.mock.calls.map((call) => call[1]),
    ).toEqual([CLIENT_ID, CLIENT_ID]);
    expect(annotationMocks.newPdfAnnotationClientId).toHaveBeenCalledTimes(1);
    expect(result.current.data.savedHighlights.map((item) => item.id)).toEqual([
      `client:${CLIENT_ID}`,
    ]);
    expect(result.current.data.textSelection).toBeNull();
  });

  it("retains a highlight until its delete commits in the same source and revision", async () => {
    const committing = deferred<{ status: string }>();
    const id = `client:${CLIENT_ID}`;
    annotationMocks.getContentAnnotations.mockResolvedValue({
      items: [annotation(id)],
    });
    annotationMocks.deleteContentAnnotation.mockReturnValue(committing.promise);
    const { result } = renderHook(() =>
      usePdfAnnotations({
        sourceId: "pdf:book:0",
        documentRevision: DOCUMENT_REVISION,
        pageIndex: 0,
        pageWidth: 200,
        pageHeight: 400,
        zoom: 1,
      }),
    );
    await waitFor(() =>
      expect(
        result.current.data.savedHighlights.map((item) => item.id),
      ).toEqual([id]),
    );
    let deleting!: Promise<void>;
    act(() => {
      deleting = result.current.actions.deleteHighlight(id);
    });
    expect(
      annotationMocks.deleteContentAnnotation,
    ).toHaveBeenCalledExactlyOnceWith(id, DOCUMENT_REVISION, "pdf:book:0");
    expect(result.current.data.savedHighlights.map((item) => item.id)).toEqual([
      id,
    ]);
    await act(async () => {
      committing.resolve({ status: "ok" });
      await deleting;
    });
    expect(result.current.data.savedHighlights).toEqual([]);
    expect(annotationMocks.getContentAnnotations).toHaveBeenLastCalledWith(
      "pdf",
      "pdf:book:0",
      DOCUMENT_REVISION,
      { signal: expect.any(AbortSignal), localOnly: true },
    );
  });

  it("observes committed local changes and retains them when a later read fails", async () => {
    const unsubscribe = vi.fn();
    let notify!: () => void;
    annotationMocks.subscribeContentAnnotations.mockImplementation(
      (_source: string, _revision: string, listener: () => void) => {
        notify = listener;
        return unsubscribe;
      },
    );
    annotationMocks.getContentAnnotations
      .mockResolvedValueOnce({ items: [annotation(7)] })
      .mockResolvedValueOnce({
        items: [annotation(7), annotation(`client:${CLIENT_ID}`)],
      })
      .mockRejectedValueOnce(new Error("refresh offline"));
    const { result, unmount } = renderHook(() =>
      usePdfAnnotations({
        sourceId: "pdf:book:0",
        documentRevision: DOCUMENT_REVISION,
        pageIndex: 0,
        pageWidth: 200,
        pageHeight: 400,
        zoom: 1,
      }),
    );
    await waitFor(() =>
      expect(result.current.data.savedHighlights).toHaveLength(1),
    );
    act(() => notify());
    await waitFor(() =>
      expect(result.current.data.savedHighlights).toHaveLength(2),
    );
    expect(annotationMocks.getContentAnnotations).toHaveBeenLastCalledWith(
      "pdf",
      "pdf:book:0",
      DOCUMENT_REVISION,
      { signal: expect.any(AbortSignal), localOnly: true },
    );
    act(() => notify());
    await waitFor(() =>
      expect(result.current.data.annotationReadError).toEqual({
        id: "content:pdf.highlightsLoadFailed",
      }),
    );
    expect(result.current.data.savedHighlights.map((item) => item.id)).toEqual([
      7,
      `client:${CLIENT_ID}`,
    ]);
    unmount();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
  });

  it("does not apply a failed delete to a replacement revision", async () => {
    const deleteRequest = deferred<{ status: string }>();
    annotationMocks.getContentAnnotations.mockImplementation(
      (_sourceType: "pdf", sourceId: string, documentRevision: string) =>
        Promise.resolve({
          items:
            documentRevision === DOCUMENT_REVISION
              ? [annotation(1, sourceId)]
              : [
                  {
                    ...annotation(2, sourceId),
                    document_revision: REPLACEMENT_REVISION,
                  },
                ],
        }),
    );
    annotationMocks.deleteContentAnnotation.mockReturnValue(
      deleteRequest.promise,
    );

    const { result, rerender } = renderHook(
      ({ documentRevision }) =>
        usePdfAnnotations({
          sourceId: "pdf:book:0",
          documentRevision,
          pageIndex: 0,
          pageWidth: 200,
          pageHeight: 400,
          zoom: 1,
        }),
      { initialProps: { documentRevision: DOCUMENT_REVISION } },
    );

    await waitFor(() =>
      expect(
        result.current.data.savedHighlights.map((item) => item.id),
      ).toEqual([1]),
    );
    let deletePromise!: Promise<void>;
    act(() => {
      deletePromise = result.current.actions.deleteHighlight(1);
    });
    rerender({ documentRevision: REPLACEMENT_REVISION });
    await waitFor(() =>
      expect(
        result.current.data.savedHighlights.map((item) => item.id),
      ).toEqual([2]),
    );

    await act(async () => {
      deleteRequest.reject(new Error("delete failed"));
      await deletePromise;
    });

    expect(result.current.data.savedHighlights.map((item) => item.id)).toEqual([
      2,
    ]);
    expect(result.current.data.selectionError).toBeNull();
  });
});
