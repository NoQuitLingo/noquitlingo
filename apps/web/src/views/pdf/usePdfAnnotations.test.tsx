// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { ContentAnnotation } from "../../api/contentAnnotations";
import type { PdfTextSelection } from "./PdfJsPage";

const annotationMocks = vi.hoisted(() => ({
  getContentAnnotations: vi.fn(),
  createContentAnnotation: vi.fn(),
  deleteContentAnnotation: vi.fn(),
}));

vi.mock("../../api/contentAnnotations", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/contentAnnotations")>()),
  ...annotationMocks,
}));

import { usePdfAnnotations } from "./usePdfAnnotations";

const annotation = (
  id: number,
  sourceId = "pdf:book:0",
): ContentAnnotation => ({
  id,
  user_id: "user",
  source_type: "pdf",
  source_id: sourceId,
  annotation_type: "highlight",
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
    annotationMocks.getContentAnnotations.mockReset();
    annotationMocks.createContentAnnotation.mockReset();
    annotationMocks.deleteContentAnnotation.mockReset();
    annotationMocks.getContentAnnotations.mockResolvedValue({ items: [] });
  });

  it("creates normalized PDF highlights through the annotation contract", async () => {
    const created = annotation(7);
    annotationMocks.createContentAnnotation.mockResolvedValue(created);
    const { result } = renderHook(() =>
      usePdfAnnotations({
        sourceId: "pdf:book:0",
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
      ),
    );
    act(() => result.current.actions.selectText(selection));
    await act(async () => {
      await result.current.actions.createHighlight("yellow");
    });

    expect(annotationMocks.createContentAnnotation).toHaveBeenCalledWith({
      source_type: "pdf",
      source_id: "pdf:book:0",
      annotation_type: "highlight",
      page_index: 0,
      text: "Selected words",
      rects: [{ left: 0.1, top: 0.1, width: 0.25, height: 0.2 }],
      color: "yellow",
      coordinate_space: "page_normalized_top_left_v1",
      page_box: "cropBox",
      page_width: 200,
      page_height: 400,
      page_rotation: 0,
      selector: {
        kind: "pdf-text-range",
        exact: "Selected words",
      },
    });
    expect(result.current.data.savedHighlights).toEqual([
      expect.objectContaining({ id: 7, text: "Highlight 7" }),
    ]);
    expect(result.current.data.textSelection).toBeNull();
  });

  it("does not restore a failed optimistic delete into a different source", async () => {
    const deleteRequest = deferred<{ status: string }>();
    annotationMocks.getContentAnnotations.mockImplementation(
      (_sourceType: "pdf", sourceId: string) =>
        Promise.resolve({
          items:
            sourceId === "pdf:first:0"
              ? [annotation(1, sourceId)]
              : [annotation(2, sourceId)],
        }),
    );
    annotationMocks.deleteContentAnnotation.mockReturnValue(
      deleteRequest.promise,
    );

    const { result, rerender } = renderHook(
      ({ sourceId }) =>
        usePdfAnnotations({
          sourceId,
          pageIndex: 0,
          pageWidth: 200,
          pageHeight: 400,
          zoom: 1,
        }),
      { initialProps: { sourceId: "pdf:first:0" } },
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
    rerender({ sourceId: "pdf:second:0" });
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
