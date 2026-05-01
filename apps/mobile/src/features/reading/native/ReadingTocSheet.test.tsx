import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, describe, expect, it, vi } from "vitest";

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  return {
    View: createHostComponent("View"),
    Text: createHostComponent("Text"),
    Pressable: createHostComponent("Pressable"),
    ScrollView: createHostComponent("ScrollView"),
    Modal: createHostComponent("Modal"),
    StyleSheet: {
      create: (styles: any) => styles,
    },
  };
});

vi.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 34, left: 0 }),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const originalConsoleError = console.error;
const consoleErrorSpy = vi
  .spyOn(console, "error")
  .mockImplementation((...args: Parameters<typeof console.error>) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("react-test-renderer is deprecated")
    ) {
      return;
    }

    originalConsoleError(...args);
  });

afterAll(() => {
  consoleErrorSpy.mockRestore();
});

import { ReadingTocSheet, resolveReadingTocItemAction } from "./ReadingTocSheet";

const renderTree = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(element);
  });
  return tree;
};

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
    const tree = renderTree(
      <ReadingTocSheet
        visible={true}
        toc={toc}
        currentSourceId="epub:book:1"
        onClose={vi.fn()}
        onSelectSourceId={vi.fn()}
      />,
    );

    expect(
      tree.root.find((instance) => instance.props.testID === "toc-row-part-1"),
    ).toBeTruthy();
    expect(
      tree.root.find((instance) => instance.props.testID === "toc-row-chapter-1"),
    ).toBeTruthy();
    expect(
      tree.root.find((instance) => instance.props.testID === "toc-current-chapter-2"),
    ).toBeTruthy();
    expect(
      tree.root.find((instance) => instance.props.testID === "toc-unavailable-appendix"),
    ).toBeTruthy();
  });

  it("emits selected source id for mapped rows", () => {
    const onSelectSourceId = vi.fn();
    const tree = renderTree(
      <ReadingTocSheet
        visible={true}
        toc={toc}
        currentSourceId="epub:book:1"
        onClose={vi.fn()}
        onSelectSourceId={onSelectSourceId}
      />,
    );

    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "toc-press-chapter-1")
        .props.onPress();
    });

    expect(onSelectSourceId).toHaveBeenCalledWith("epub:book:0", "navigate");
  });

  it("resolves mapped, current, and unmapped actions", () => {
    expect(
      resolveReadingTocItemAction({ id: "a", title: "A", source_id: "epub:book:2" }, "epub:book:1"),
    ).toEqual({ type: "navigate", sourceId: "epub:book:2" });
    expect(
      resolveReadingTocItemAction({ id: "b", title: "B", source_id: "epub:book:1" }, "epub:book:1"),
    ).toEqual({ type: "current", sourceId: "epub:book:1" });
    expect(resolveReadingTocItemAction({ id: "c", title: "C" }, "epub:book:1")).toBeNull();
  });
});
