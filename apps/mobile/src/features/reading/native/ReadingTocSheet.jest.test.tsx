import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import {
  ReadingTocSheet,
  resolveReadingTocItemAction,
} from "./ReadingTocSheet";
import type { NativeBottomSheetProps } from "../../../components/ui/NativeBottomSheet.types";
import { subscribeToNativePresentations } from "../../../components/ui/nativePresentation";
import { colorTokensByTheme } from "../../../styles/tokens";

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 34, left: 0 }),
}));

// Keep the iOS presentation boundary that stops Assistant camera sharing.
jest.mock("../../../components/ui/NativeBottomSheet.platform", () => {
  const { View } = jest.requireActual("react-native");
  return {
    NativeBottomSheet: ({
      backgroundColor,
      children,
      visible,
      onDismiss,
    }: NativeBottomSheetProps) => (
      <View
        style={{ backgroundColor }}
        testID="toc-native-sheet"
        onDismiss={visible ? undefined : onDismiss}
      >
        {children}
      </View>
    ),
  };
});

const toc = [
  {
    id: "part-1",
    title: "Part 1",
    children: [
      { id: "chapter-1", title: "Chapter 1", source_id: "epub:book:0" },
      { id: "chapter-2", title: "Chapter 2", source_id: "epub:book:1" },
    ],
  },
  { id: "appendix", title: "Appendix" },
];

const chapters = Array.from({ length: 54 }, (_, i) => ({
  id: `ch-${i + 1}`,
  title: `Chapter ${i + 1}`,
  source_id: `epub:book:${i}`,
}));

function lateChapterSheet(visible: boolean, entries = chapters) {
  return (
    <ReadingTocSheet
      visible={visible}
      toc={entries}
      currentSourceId="epub:book:27"
      onClose={jest.fn()}
      onSelectSourceId={jest.fn()}
    />
  );
}

function layoutToc() {
  fireEvent(screen.getByTestId("toc-list"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 360, height: 400 } },
  });
}

describe("ReadingTocSheet", () => {
  beforeEach(() => jest.useFakeTimers());
  afterEach(() => jest.useRealTimers());

  it("renders nested TOC rows with current and unavailable states", () => {
    render(
      <ReadingTocSheet
        visible={true}
        toc={toc}
        currentSourceId="epub:book:1"
        tocProgressBySourceId={{
          "epub:book:0": { status: "completed", progressPercent: 100 },
          "epub:book:1": { status: "in_progress", progressPercent: 45 },
        }}
        onClose={jest.fn()}
        onSelectSourceId={jest.fn()}
      />,
    );

    layoutToc();
    expect(screen.getByTestId("toc-row-part-1")).toBeTruthy();
    expect(screen.getByTestId("toc-row-chapter-1")).toBeTruthy();
    expect(screen.getByTestId("toc-progress-chapter-1").props.children).toBe(
      "Done",
    );
    expect(screen.getByTestId("toc-current-chapter-2")).toBeTruthy();
    expect(screen.getByTestId("toc-progress-chapter-2")).toHaveTextContent(
      "45%",
    );
    expect(screen.getByTestId("toc-unavailable-appendix")).toBeTruthy();
    expect(screen.queryByTestId("toc-close")).toBeNull();
    expect(screen.getByTestId("toc-native-sheet").props.style).toMatchObject({
      backgroundColor: colorTokensByTheme.light.surface.raised,
    });
  });

  it("notifies the Assistant on presentation and navigates only after dismissal", () => {
    const onPresented = jest.fn();
    const unsubscribe = subscribeToNativePresentations(onPresented);
    const onSelectSourceId = jest.fn();
    try {
      render(
        <ReadingTocSheet
          visible={true}
          toc={toc}
          currentSourceId="epub:book:1"
          onClose={jest.fn()}
          onSelectSourceId={onSelectSourceId}
        />,
      );
      expect(onPresented).toHaveBeenCalledTimes(1);
      layoutToc();
      fireEvent.press(screen.getByTestId("toc-press-chapter-1"));
      expect(onSelectSourceId).not.toHaveBeenCalled();
      fireEvent(screen.getByTestId("toc-native-sheet"), "dismiss");
      expect(onSelectSourceId).toHaveBeenCalledWith("epub:book:0", "navigate");
      expect(onPresented).toHaveBeenCalledTimes(1);
    } finally {
      unsubscribe();
    }
  });

  it("starts around the current chapter when its TOC page arrives and on reopen", () => {
    const { rerender } = render(lateChapterSheet(true, chapters.slice(0, 12)));
    layoutToc();
    const expectCurrentWindow = () => {
      layoutToc();
      expect(screen.getByTestId("toc-current-ch-28")).toHaveTextContent(
        "Current",
      );
      expect(screen.queryByTestId("toc-row-ch-1")).toBeNull();
    };
    rerender(lateChapterSheet(true));
    expectCurrentWindow();
    rerender(lateChapterSheet(false));
    rerender(lateChapterSheet(true));
    expectCurrentWindow();
  });

  it("does not jump to a newly loaded chapter after the reader starts browsing", () => {
    const { rerender } = render(lateChapterSheet(true, chapters.slice(0, 12)));
    layoutToc();
    fireEvent(screen.getByTestId("toc-list"), "scrollBeginDrag");
    rerender(lateChapterSheet(true));
    layoutToc();
    expect(screen.getByTestId("toc-row-ch-1")).toBeOnTheScreen();
    expect(screen.queryByTestId("toc-current-ch-28")).toBeNull();
  });

  it("requests the next TOC page from the virtualized list footer", () => {
    const onLoadMore = jest.fn();
    render(
      <ReadingTocSheet
        visible={true}
        toc={toc}
        currentSourceId="epub:book:1"
        hasMore={true}
        onLoadMore={onLoadMore}
        onClose={jest.fn()}
        onSelectSourceId={jest.fn()}
      />,
    );

    fireEvent.press(screen.getByTestId("toc-load-more"));

    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it("resolves mapped, current, and unmapped actions", () => {
    expect(
      resolveReadingTocItemAction(
        { id: "a", title: "A", source_id: "epub:book:2" },
        "epub:book:1",
      ),
    ).toEqual({ type: "navigate", sourceId: "epub:book:2" });
    expect(
      resolveReadingTocItemAction(
        { id: "b", title: "B", source_id: "epub:book:1" },
        "epub:book:1",
      ),
    ).toEqual({ type: "current", sourceId: "epub:book:1" });
    expect(
      resolveReadingTocItemAction({ id: "c", title: "C" }, "epub:book:1"),
    ).toBeNull();
  });
});
