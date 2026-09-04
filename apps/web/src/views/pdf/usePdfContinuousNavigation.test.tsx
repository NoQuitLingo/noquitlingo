// @vitest-environment jsdom

import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const pdfApiMocks = vi.hoisted(() => ({
  putPdfProgress: vi.fn(),
}));

vi.mock("../../api/pdf", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../api/pdf")>()),
  putPdfProgress: pdfApiMocks.putPdfProgress,
}));

import { usePdfContinuousNavigation } from "./usePdfContinuousNavigation";

const DOCUMENT_REVISION = `sha256:${"a".repeat(64)}`;

const defaultOptions = {
  sourceId: "pdf:book:0",
  documentRevision: DOCUMENT_REVISION,
  pageCount: 100,
  pageIndex: 50,
  onPageIndexChange: vi.fn(),
  scrollLayoutReady: false,
  readerViewportWidth: 1000,
  renderedPageWidth: 800,
  hasActiveSelection: false,
  toolsMenuOpen: false,
};

const rect = (top: number, bottom: number): DOMRect =>
  ({
    x: 0,
    y: top,
    top,
    bottom,
    left: 0,
    right: 800,
    width: 800,
    height: bottom - top,
    toJSON: () => ({}),
  }) as DOMRect;

describe("usePdfContinuousNavigation", () => {
  beforeEach(() => {
    pdfApiMocks.putPdfProgress.mockReset();
    pdfApiMocks.putPdfProgress.mockResolvedValue(undefined);
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("clamps page changes and persists each accepted navigation once", async () => {
    const onPageIndexChange = vi.fn();
    const { result } = renderHook(() =>
      usePdfContinuousNavigation({
        ...defaultOptions,
        pageCount: 10,
        pageIndex: 2,
        onPageIndexChange,
      }),
    );

    await act(async () => {
      await result.current.actions.goToPage(999);
    });
    await act(async () => {
      await result.current.actions.goToPage(9);
    });

    expect(onPageIndexChange).toHaveBeenCalledTimes(1);
    expect(onPageIndexChange).toHaveBeenCalledWith(9);
    expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledTimes(1);
    expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
      "pdf:book:0",
      9,
      DOCUMENT_REVISION,
    );
    expect(result.current.data.savingProgress).toBe(false);
  });

  it("keeps thumbnail rendering windowed and resets it for a new source", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const { result, rerender } = renderHook(
      ({ sourceId, pageIndex }) =>
        usePdfContinuousNavigation({
          ...defaultOptions,
          sourceId,
          pageIndex,
        }),
      {
        initialProps: { sourceId: "pdf:first:0", pageIndex: 50 },
      },
    );

    await waitFor(() => {
      expect(result.current.actions.shouldRenderThumbnailImage(46)).toBe(true);
      expect(result.current.actions.shouldRenderThumbnailImage(54)).toBe(true);
    });
    expect(result.current.actions.shouldRenderThumbnailImage(45)).toBe(false);

    rerender({ sourceId: "pdf:first:0", pageIndex: 60 });
    await waitFor(() =>
      expect(result.current.actions.shouldRenderThumbnailImage(64)).toBe(true),
    );
    expect(result.current.actions.shouldRenderThumbnailImage(50)).toBe(true);

    rerender({ sourceId: "pdf:second:0", pageIndex: 60 });
    await waitFor(() =>
      expect(result.current.actions.shouldRenderThumbnailImage(50)).toBe(false),
    );
    expect(result.current.actions.shouldRenderThumbnailImage(56)).toBe(true);
    expect(result.current.actions.shouldRenderThumbnailImage(64)).toBe(true);
  });

  it("uses the RAF layout fallback to track the most visible scroll page", async () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    let frameCallback: FrameRequestCallback | null = null;
    vi.stubGlobal(
      "requestAnimationFrame",
      vi.fn((callback: FrameRequestCallback) => {
        frameCallback = callback;
        return 1;
      }),
    );
    vi.stubGlobal("cancelAnimationFrame", vi.fn());

    const onPageIndexChange = vi.fn();
    const { result } = renderHook(() =>
      usePdfContinuousNavigation({
        ...defaultOptions,
        pageCount: 3,
        pageIndex: 0,
        onPageIndexChange,
      }),
    );
    const viewport = document.createElement("main");
    viewport.getBoundingClientRect = () => rect(0, 500);
    const firstPage = document.createElement("div");
    firstPage.getBoundingClientRect = () => rect(-400, 100);
    const secondPage = document.createElement("div");
    secondPage.getBoundingClientRect = () => rect(100, 500);
    const thirdPage = document.createElement("div");
    thirdPage.getBoundingClientRect = () => rect(500, 900);

    act(() => {
      result.current.actions.registerReaderViewport(viewport);
      result.current.actions.registerScrollPage(0, firstPage);
      result.current.actions.registerScrollPage(1, secondPage);
      result.current.actions.registerScrollPage(2, thirdPage);
      result.current.actions.selectReaderMode("scroll");
    });
    act(() => viewport.dispatchEvent(new Event("scroll")));
    expect(frameCallback).not.toBeNull();
    act(() => frameCallback?.(0));

    await waitFor(() => expect(onPageIndexChange).toHaveBeenCalledWith(1));
    expect(pdfApiMocks.putPdfProgress).toHaveBeenCalledWith(
      "pdf:book:0",
      1,
      DOCUMENT_REVISION,
    );
  });
});
