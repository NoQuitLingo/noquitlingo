// @vitest-environment jsdom

import { useLayoutEffect } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const saveProgress = vi.fn();

import { usePdfContinuousNavigation } from "./usePdfContinuousNavigation";

const DOCUMENT_REVISION = `sha256:${"a".repeat(64)}`;

const defaultOptions = {
  sourceId: "pdf:book:0",
  scopeKey: "account-a:1",
  thumbnailsReady: true,
  progressReady: true,
  documentRevision: DOCUMENT_REVISION,
  saveProgress,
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

type Navigation = ReturnType<typeof usePdfContinuousNavigation>;
const renderedThumbnails = (navigation: Navigation, pageCount = 100) =>
  Array.from({ length: pageCount }, (_, index) => index).filter(
    navigation.actions.shouldRenderThumbnailImage,
  );
const settleThumbnails = (
  result: { current: Navigation },
  pageCount = 100,
  settled = new Set<number>(),
) => {
  for (let batch = 0; batch < pageCount; batch += 1) {
    const loading = renderedThumbnails(result.current, pageCount).filter(
      (index) => !settled.has(index),
    );
    if (loading.length === 0) return settled;
    expect(loading.length).toBeLessThanOrEqual(2);
    act(() => {
      loading.forEach((index) => {
        settled.add(index);
        result.current.actions.settleThumbnailImage(index);
      });
    });
  }
  return settled;
};

describe("usePdfContinuousNavigation", () => {
  beforeEach(() => {
    saveProgress.mockReset();
    saveProgress.mockResolvedValue(undefined);
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("clamps page changes and persists each accepted navigation once", async () => {
    const onPageIndexChange = vi.fn();
    const { result, rerender } = renderHook(
      ({ pageIndex, progressReady }) =>
        usePdfContinuousNavigation({
          ...defaultOptions,
          pageCount: 10,
          pageIndex,
          progressReady,
          onPageIndexChange,
        }),
      { initialProps: { pageIndex: 2, progressReady: true } },
    );

    await act(async () => {
      await result.current.actions.goToPage(999);
    });
    await act(async () => {
      await result.current.actions.goToPage(9);
    });

    expect(onPageIndexChange).toHaveBeenCalledTimes(1);
    expect(onPageIndexChange).toHaveBeenCalledWith(9);
    rerender({ pageIndex: 9, progressReady: false });
    expect(saveProgress).not.toHaveBeenCalled();
    rerender({ pageIndex: 9, progressReady: true });
    expect(saveProgress).toHaveBeenCalledTimes(1);
    expect(saveProgress).toHaveBeenCalledWith(9);
    await waitFor(() => expect(result.current.data.savingProgress).toBe(false));
  });

  it("admits two eligible thumbnails only when ready and releases one slot per settlement", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const { result, rerender } = renderHook(
      ({ thumbnailsReady }) =>
        usePdfContinuousNavigation({ ...defaultOptions, thumbnailsReady }),
      { initialProps: { thumbnailsReady: false } },
    );
    expect(renderedThumbnails(result.current)).toEqual([]);
    rerender({ thumbnailsReady: true });
    expect(renderedThumbnails(result.current)).toEqual([49, 50]);
    act(() => result.current.actions.settleThumbnailImage(50));
    expect(renderedThumbnails(result.current)).toEqual([49, 50, 51]);
    act(() => result.current.actions.settleThumbnailImage(50));
    act(() => result.current.actions.settleThumbnailImage(99));
    expect(renderedThumbnails(result.current)).toEqual([49, 50, 51]);

    rerender({ thumbnailsReady: false });
    act(() => result.current.actions.settleThumbnailImage(49));
    expect(renderedThumbnails(result.current)).toEqual([49, 50, 51]);
    rerender({ thumbnailsReady: true });
    expect(renderedThumbnails(result.current)).toEqual([48, 49, 50, 51]);
  });

  it("retains completed thumbnails and bounds new demand to the page windows", () => {
    vi.stubGlobal("IntersectionObserver", undefined);
    const { result, rerender } = renderHook(
      ({ pageIndex, pageCount }) =>
        usePdfContinuousNavigation({ ...defaultOptions, pageIndex, pageCount }),
      { initialProps: { pageIndex: 50, pageCount: 100 } },
    );
    const settled = settleThumbnails(result);
    expect(renderedThumbnails(result.current)).toEqual([
      46, 47, 48, 49, 50, 51, 52, 53, 54,
    ]);
    rerender({ pageIndex: 60, pageCount: 100 });
    expect(renderedThumbnails(result.current)).toHaveLength(11);
    expect(result.current.actions.shouldRenderThumbnailImage(50)).toBe(true);
    settleThumbnails(result, 100, settled);
    expect(result.current.actions.shouldRenderThumbnailImage(56)).toBe(true);
    expect(result.current.actions.shouldRenderThumbnailImage(64)).toBe(true);
    expect(result.current.actions.shouldRenderThumbnailImage(65)).toBe(false);

    rerender({ pageIndex: 0, pageCount: 3 });
    settleThumbnails(result);
    expect(renderedThumbnails(result.current)).toEqual([0, 1, 2]);
  });

  it.each([
    ["source", { sourceId: "pdf:second:0" }],
    ["revision", { documentRevision: `sha256:${"b".repeat(64)}` }],
    ["account", { scopeKey: "account-b:2" }],
    ["account runtime", { scopeKey: "account-a:3" }],
  ])(
    "resets before render on %s retirement and ignores old completions after returning",
    (_label, replacement) => {
      vi.stubGlobal("IntersectionObserver", undefined);
      const renders: number[][] = [];
      const { result, rerender } = renderHook(
        (options) => {
          const navigation = usePdfContinuousNavigation(options);
          renders.push(renderedThumbnails(navigation));
          return navigation;
        },
        { initialProps: defaultOptions },
      );
      const retiredSettlement = result.current.actions.settleThumbnailImage;
      act(() => retiredSettlement(50));
      expect(renderedThumbnails(result.current)).toHaveLength(3);

      for (const options of [
        { ...defaultOptions, ...replacement },
        defaultOptions,
      ]) {
        renders.length = 0;
        rerender(options);
        expect(renders[0]).toEqual([]);
        expect(renderedThumbnails(result.current)).toEqual([49, 50]);
        act(() => retiredSettlement(50));
        expect(renderedThumbnails(result.current)).toEqual([49, 50]);
      }
      act(() => result.current.actions.settleThumbnailImage(50));
      expect(renderedThumbnails(result.current)).toEqual([49, 50, 51]);
    },
  );

  it("ignores retired observer demand and bounds a large active batch by pageCount", () => {
    const callbacks: IntersectionObserverCallback[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      vi.fn(function (callback: IntersectionObserverCallback) {
        callbacks.push(callback);
        return { observe: vi.fn(), disconnect: vi.fn() };
      }),
    );
    const { result, rerender } = renderHook(
      ({ scopeKey }) => {
        const navigation = usePdfContinuousNavigation({
          ...defaultOptions,
          scopeKey,
        });
        const { registerThumbnailNav } = navigation.actions;
        useLayoutEffect(() => {
          registerThumbnailNav(document.createElement("nav"));
        }, [registerThumbnailNav]);
        return navigation;
      },
      { initialProps: { scopeKey: "account-a:1" } },
    );
    const notify = (
      callback: IntersectionObserverCallback,
      indexes: number[],
    ) => {
      const entries: IntersectionObserverEntry[] = indexes.map((index) => {
        const target = document.createElement("button");
        target.dataset.pdfThumbnailIndex = String(index);
        return {
          target,
          isIntersecting: true,
          intersectionRatio: 1,
          boundingClientRect: rect(0, 1),
          intersectionRect: rect(0, 1),
          rootBounds: null,
          time: 0,
        };
      });
      act(() => callback(entries, {} as IntersectionObserver));
    };
    const retiredObserver = callbacks[0];
    rerender({ scopeKey: "account-b:2" });
    notify(retiredObserver, [0]);
    const settled = settleThumbnails(result);
    expect(renderedThumbnails(result.current)).toEqual([
      46, 47, 48, 49, 50, 51, 52, 53, 54,
    ]);

    notify(
      callbacks.at(-1)!,
      Array.from({ length: 120 }, (_, index) => index - 10),
    );
    expect(renderedThumbnails(result.current, 110)).toHaveLength(11);
    settleThumbnails(result, 110, settled);
    expect(renderedThumbnails(result.current, 110)).toHaveLength(100);
    expect(result.current.actions.shouldRenderThumbnailImage(-1)).toBe(false);
    expect(result.current.actions.shouldRenderThumbnailImage(100)).toBe(false);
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
    const { result, rerender } = renderHook(
      (pageIndex: number) =>
        usePdfContinuousNavigation({
          ...defaultOptions,
          pageCount: 3,
          pageIndex,
          onPageIndexChange,
        }),
      { initialProps: 0 },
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
    expect(frameCallback).toBeNull();
    act(() => viewport.dispatchEvent(new Event("wheel")));
    act(() => viewport.dispatchEvent(new Event("scroll")));
    expect(frameCallback).not.toBeNull();
    act(() => frameCallback?.(0));

    await waitFor(() => expect(onPageIndexChange).toHaveBeenCalledWith(1));
    rerender(1);
    expect(saveProgress).toHaveBeenCalledWith(1);
  });
});
