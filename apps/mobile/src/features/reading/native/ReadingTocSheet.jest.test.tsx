import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import {
  ReadingTocSheet,
  resolveReadingTocItemAction,
} from "./ReadingTocSheet";
import { colorTokensByTheme } from "../../../styles/tokens";

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 34, left: 0 }),
}));

jest.mock("../../../components/ui/NativeBottomSheet", () => {
  const { View } = jest.requireActual("react-native");
  return {
    NativeBottomSheet: ({
      backgroundColor,
      children,
    }: {
      backgroundColor?: string;
      children: React.ReactNode;
    }) => (
      <View style={{ backgroundColor }} testID="toc-native-sheet">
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

describe("ReadingTocSheet", () => {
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

    expect(screen.getByTestId("toc-row-part-1")).toBeTruthy();
    expect(screen.getByTestId("toc-row-chapter-1")).toBeTruthy();
    expect(screen.getByTestId("toc-progress-chapter-1").props.children).toBe(
      "Done",
    );
    expect(screen.getByTestId("toc-current-chapter-2")).toBeTruthy();
    expect(screen.queryByText("45%")).toBeNull();
    expect(screen.getByTestId("toc-unavailable-appendix")).toBeTruthy();
    expect(screen.queryByTestId("toc-close")).toBeNull();
    expect(screen.getByTestId("toc-native-sheet").props.style).toMatchObject({
      backgroundColor: colorTokensByTheme.light.surface.raised,
    });
  });

  it("emits selected source id for mapped rows", () => {
    const onSelectSourceId = jest.fn();
    render(
      <ReadingTocSheet
        visible={true}
        toc={toc}
        currentSourceId="epub:book:1"
        onClose={jest.fn()}
        onSelectSourceId={onSelectSourceId}
      />,
    );

    fireEvent.press(screen.getByTestId("toc-press-chapter-1"));

    expect(onSelectSourceId).toHaveBeenCalledWith("epub:book:0", "navigate");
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
