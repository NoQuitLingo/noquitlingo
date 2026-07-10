import React from "react";
import { act, render } from "@testing-library/react-native/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";

let latestLegendListProps: any;
const legendListApi = {
  scrollToIndex: vi.fn(),
  getState: vi.fn(() => ({
    positionAtIndex: (index: number) => index * 240,
  })),
};

const { mockImageGetSize, mockImagePrefetch } = vi.hoisted(() => ({
  mockImageGetSize: vi.fn(),
  mockImagePrefetch: vi.fn(),
}));

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  const Image = createHostComponent("Image") as any;
  Image.getSize = mockImageGetSize;
  Image.prefetch = mockImagePrefetch;

  return {
    View: createHostComponent("View"),
    Text: createHostComponent("Text"),
    Pressable: createHostComponent("Pressable"),
    Image,
    StyleSheet: {
      create: (styles: unknown) => styles,
      flatten: (style: any) => style,
    },
  };
});

vi.mock("./LegendListAdapter", async () => {
  const React = await import("react");

  const LegendList = React.forwardRef<any, any>((props, ref) => {
    latestLegendListProps = props;
    React.useImperativeHandle(ref, () => legendListApi);

    return React.createElement(
      "LegendList",
      { testID: "page-legend-list" },
      (props.data || []).map((item: any, index: number) => {
        const child = props.renderItem({ item, index });
        return React.createElement(
          React.Fragment,
          { key: item.nodeId || index },
          child,
        );
      }),
    );
  });

  return { LegendList };
});

beforeEach(() => {
  mockImageGetSize.mockReset();
  mockImagePrefetch.mockReset();
  legendListApi.scrollToIndex.mockReset();
});

import {
  NativePageReadingRenderer,
  type NativePageReadingRendererHandle,
} from "./NativePageReadingRenderer";
import type { NativeReadingNode } from "./types";

const renderTree = (element: React.ReactElement) => {
  return render(element);
};

const pageNodes: NativeReadingNode[] = [
  {
    kind: "article-header",
    nodeId: "article-header",
    blockIndex: -1,
    title: "Illustrated Chapter",
    metaLine: "demo.epub",
  },
  {
    kind: "image",
    nodeId: "image:4",
    blockIndex: 4,
    blockId: "b4",
    anchorId: "epub:book:0#b4",
    pageIndex: 4,
    imageWidth: 1200,
    imageHeight: 1800,
    imagePath: "images/page 4.png",
    alt: "Page four",
    caption: "Caption four",
  },
  {
    kind: "image",
    nodeId: "image:7",
    blockIndex: 7,
    blockId: "b7",
    anchorId: "epub:book:0#b7",
    pageIndex: 7,
    imagePath: "images/page 7.png",
  },
];

describe("NativePageReadingRenderer", () => {
  it("renders ordered image pages with asset URLs and real aspect ratios", () => {
    const nodes: NativeReadingNode[] = [
      {
        kind: "article-header",
        nodeId: "article-header",
        blockIndex: -1,
        title: "Illustrated Chapter",
        metaLine: "demo.epub",
      },
      {
        kind: "image",
        nodeId: "image:4",
        blockIndex: 4,
        blockId: "b4",
        anchorId: "epub:book:0#b4",
        pageIndex: 4,
        imageWidth: 1200,
        imageHeight: 1800,
        imagePath: "images/page 4.png",
        alt: "Page four",
        caption: "Caption four",
      },
    ];

    const screen = renderTree(
      <NativePageReadingRenderer
        nodes={nodes}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
        accessToken="token-1"
        onImagePress={() => {}}
      />,
    );

    expect(latestLegendListProps.data).toHaveLength(2);
    expect(latestLegendListProps.data[1]).toMatchObject({
      kind: "image",
      pageIndex: 4,
      imageWidth: 1200,
      imageHeight: 1800,
    });

    expect(screen.getByText("Image pages")).toBeTruthy();

    const image = screen.UNSAFE_getByType("Image" as any);
    const imageUrl = new URL(image.props.source.uri);
    expect(imageUrl.searchParams.get("source_id")).toBe("epub:book:0");
    expect(imageUrl.searchParams.get("path")).toBe("images/page 4.png");
    expect(imageUrl.searchParams.get("token")).toBe("token-1");
    expect(image.props.style).toMatchObject({ aspectRatio: 1200 / 1800 });
  });

  it("uses a portrait page fallback without probing remote image dimensions", () => {
    const nodes: NativeReadingNode[] = [
      {
        kind: "image",
        nodeId: "image:0",
        blockIndex: 0,
        imagePath: "images/page.png",
      },
    ];

    const screen = renderTree(
      <NativePageReadingRenderer
        nodes={nodes}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
      />,
    );

    const image = screen.UNSAFE_getByType("Image" as any);
    expect(image.props.style).toMatchObject({ aspectRatio: 2 / 3 });
    expect(mockImageGetSize).not.toHaveBeenCalled();
  });

  it("shows a clear empty state when no image pages are available", () => {
    const screen = renderTree(
      <NativePageReadingRenderer
        nodes={[
          {
            kind: "article-header",
            nodeId: "article-header",
            blockIndex: -1,
            title: "Empty Chapter",
          } as any,
        ]}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
      />,
    );

    expect(screen.getByText("No image pages available.")).toBeTruthy();
  });

  it("opens near the saved dense page index without counting header rows", () => {
    renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
        initialPageIndex={1}
      />,
    );

    expect(latestLegendListProps.initialScrollIndex).toBe(2);
    expect(latestLegendListProps.maintainVisibleContentPosition).toBe(true);
  });

  it("enables LegendList recycling and page item size estimates", () => {
    renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
      />,
    );

    expect(latestLegendListProps.recycleItems).toBe(true);
    expect(latestLegendListProps.getEstimatedItemSize(0, latestLegendListProps.data[0], "article-header")).toBeGreaterThan(0);
    expect(latestLegendListProps.getEstimatedItemSize(1, latestLegendListProps.data[1], "image")).toBeGreaterThan(0);
  });

  it("jumps to dense page indexes through its imperative handle", () => {
    const rendererRef = React.createRef<NativePageReadingRendererHandle>();

    renderTree(
      <NativePageReadingRenderer
        ref={rendererRef}
        nodes={pageNodes}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
      />,
    );

    act(() => {
      rendererRef.current?.jumpToPage(1, { animated: false });
    });

    expect(legendListApi.scrollToIndex).toHaveBeenCalledWith({
      animated: false,
      index: 2,
    });
  });

  it("does not render the old top page controls", () => {
    const screen = renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
        initialPageIndex={1}
      />,
    );

    const pageControls = screen
      .UNSAFE_queryAllByType("Pressable" as any)
      .filter((instance) =>
        ["Previous page", "Next page"].includes(
          instance.props.accessibilityLabel,
        ),
      );
    expect(pageControls).toHaveLength(0);
  });

  it("renders bottom continuation links for adjacent TOC sections", () => {
    const screen = renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sourceId="epub:book:1"
        baseUrl="https://api.test"
        previousSection={{ title: "Previous Chapter", sourceId: "epub:book:0" }}
        nextSection={{ title: "Next Chapter", sourceId: "epub:book:2" }}
        onNavigateToSection={() => {}}
      />,
    );

    expect(screen.getByText("Previous section")).toBeTruthy();
    expect(screen.getByText("Previous Chapter")).toBeTruthy();
    expect(screen.getByText("Keep scrolling to continue")).toBeTruthy();
    expect(screen.getByText("Next Chapter")).toBeTruthy();
  });

  it("renders multiple loaded image sections in one LegendList surface", () => {
    renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sourceId="epub:book:1"
        baseUrl="https://api.test"
        sections={[
          {
            sourceId: "epub:book:1",
            title: "Current Chapter",
            nodes: pageNodes,
          },
          {
            sourceId: "epub:book:2",
            title: "Next Chapter",
            nodes: [
              {
                kind: "article-header",
                nodeId: "article-header-next",
                blockIndex: -1,
                title: "Next Chapter",
              },
              {
                kind: "image",
                nodeId: "image:next",
                blockIndex: 0,
                pageIndex: 0,
                imagePath: "images/next.png",
              },
            ],
          },
        ]}
      />,
    );

    const imageRows = latestLegendListProps.data.filter(
      (item: any) => item.kind === "image",
    );
    expect(imageRows.map((item: any) => item.sectionSourceId)).toEqual([
      "epub:book:1",
      "epub:book:1",
      "epub:book:2",
    ]);
  });

  it("prefetches adjacent page image URLs", () => {
    renderTree(
      <NativePageReadingRenderer
        nodes={[
          ...pageNodes,
          {
            kind: "image",
            nodeId: "image:8",
            blockIndex: 8,
            pageIndex: 8,
            imagePath: "images/page 8.png",
          },
        ]}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
        accessToken="token-1"
        initialPageIndex={1}
      />,
    );

    expect(mockImagePrefetch).toHaveBeenCalledTimes(2);
    const urls = mockImagePrefetch.mock.calls.map(([url]) => new URL(url));
    expect(urls.map((url) => url.searchParams.get("path"))).toEqual([
      "images/page 4.png",
      "images/page 8.png",
    ]);
    expect(urls[0].searchParams.get("token")).toBe("token-1");
  });

  it("prefetches adjacent section image URLs", () => {
    renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sourceId="epub:book:1"
        baseUrl="https://api.test"
        accessToken="token-1"
        initialPageIndex={0}
        previousLoadedSection={{
          sourceId: "epub:book:0",
          title: "Previous Chapter",
          nodes: [
            {
              kind: "image",
              nodeId: "image:previous",
              blockIndex: 0,
              imagePath: "images/previous.png",
            },
          ],
        }}
        nextLoadedSection={{
          sourceId: "epub:book:2",
          title: "Next Chapter",
          nodes: [
            {
              kind: "image",
              nodeId: "image:next",
              blockIndex: 0,
              imagePath: "images/next.png",
            },
          ],
        }}
      />,
    );

    const urls = mockImagePrefetch.mock.calls.map(([url]) => new URL(url));
    expect(urls.map((url) => url.searchParams.get("source_id"))).toContain(
      "epub:book:0",
    );
    expect(urls.map((url) => url.searchParams.get("source_id"))).toContain(
      "epub:book:2",
    );
    expect(urls.map((url) => url.searchParams.get("path"))).toContain(
      "images/previous.png",
    );
    expect(urls.map((url) => url.searchParams.get("path"))).toContain(
      "images/next.png",
    );
  });

  it("reports dense visible page indexes from viewable image rows", () => {
    const onVisiblePageChange = vi.fn();

    renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
        onVisiblePageChange={onVisiblePageChange}
      />,
    );

    act(() => {
      latestLegendListProps.onViewableItemsChanged?.({
        viewableItems: [{ index: 0, item: pageNodes[0] }],
      });
    });
    expect(onVisiblePageChange).not.toHaveBeenCalled();

    act(() => {
      latestLegendListProps.onViewableItemsChanged?.({
        viewableItems: [{ index: 2, item: pageNodes[2] }],
      });
    });

    expect(onVisiblePageChange).toHaveBeenCalledWith({
      pageIndex: 1,
      pageCount: 2,
      sourceId: "epub:book:0",
    });
  });

  it("reports the page selected by the viewport top anchor instead of the first viewable row", () => {
    const onVisiblePageChange = vi.fn();

    renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
        onVisiblePageChange={onVisiblePageChange}
      />,
    );

    act(() => {
      latestLegendListProps.onScroll?.({
        nativeEvent: { contentOffset: { y: 260 } },
      });
      latestLegendListProps.onViewableItemsChanged?.({
        viewableItems: [
          { index: 1, item: pageNodes[1] },
          { index: 2, item: pageNodes[2] },
        ],
      });
    });

    expect(onVisiblePageChange).toHaveBeenLastCalledWith({
      pageIndex: 1,
      pageCount: 2,
      sourceId: "epub:book:0",
    });
  });

  it("reports the only page when a chapter contains exactly one image", () => {
    const onVisiblePageChange = vi.fn();
    const singlePageNodes: NativeReadingNode[] = [
      {
        kind: "article-header",
        nodeId: "article-header",
        blockIndex: -1,
        title: "Single image chapter",
        metaLine: "demo.epub",
      },
      {
        kind: "image",
        nodeId: "image:only",
        blockIndex: 0,
        pageIndex: 0,
        imagePath: "images/only.png",
      },
    ];

    renderTree(
      <NativePageReadingRenderer
        nodes={singlePageNodes}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
        onVisiblePageChange={onVisiblePageChange}
      />,
    );

    expect(onVisiblePageChange).toHaveBeenCalledWith({
      pageIndex: 0,
      pageCount: 1,
      sourceId: "epub:book:0",
    });
  });

  it("force publishes the only page again through its imperative handle", () => {
    const rendererRef = React.createRef<NativePageReadingRendererHandle>();
    const onVisiblePageChange = vi.fn();
    const singlePageNodes: NativeReadingNode[] = [
      {
        kind: "image",
        nodeId: "image:only",
        blockIndex: 0,
        pageIndex: 0,
        imagePath: "images/only.png",
      },
    ];

    renderTree(
      <NativePageReadingRenderer
        ref={rendererRef}
        nodes={singlePageNodes}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
        onVisiblePageChange={onVisiblePageChange}
      />,
    );
    expect(onVisiblePageChange).toHaveBeenCalledOnce();
    onVisiblePageChange.mockClear();

    act(() => {
      rendererRef.current?.publishCurrentAnchor();
    });

    expect(onVisiblePageChange).toHaveBeenCalledWith({
      pageIndex: 0,
      pageCount: 1,
      sourceId: "epub:book:0",
    });
  });

  it("reports the last rendered page when all pages fit without scrolling", () => {
    const onVisiblePageChange = vi.fn();
    renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
        onVisiblePageChange={onVisiblePageChange}
      />,
    );

    act(() => {
      latestLegendListProps.onLayout?.({
        nativeEvent: { layout: { height: 600 } },
      });
      latestLegendListProps.onContentSizeChange?.(0, 420);
    });

    expect(onVisiblePageChange).toHaveBeenLastCalledWith({
      pageIndex: 1,
      pageCount: 2,
      sourceId: "epub:book:0",
    });
  });

  it("keeps the current section final page at true bottom when the next section is only a continuation", () => {
    const onVisiblePageChange = vi.fn();
    renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
        nextSection={{ title: "Next Chapter", sourceId: "epub:book:1" }}
        onVisiblePageChange={onVisiblePageChange}
      />,
    );

    act(() => {
      latestLegendListProps.onScroll?.({
        nativeEvent: {
          contentOffset: { y: 700 },
          contentSize: { height: 1000 },
          layoutMeasurement: { height: 300 },
        },
      });
    });

    expect(onVisiblePageChange).toHaveBeenLastCalledWith({
      pageIndex: 1,
      pageCount: 2,
      sourceId: "epub:book:0",
    });
  });

  it("reports the next section local page when that section is rendered at true bottom", () => {
    const onVisiblePageChange = vi.fn();
    const nextSectionNodes: NativeReadingNode[] = [
      {
        kind: "article-header",
        nodeId: "article-header-next",
        blockIndex: -1,
        title: "Next Chapter",
      },
      {
        kind: "image",
        nodeId: "image:next",
        blockIndex: 0,
        pageIndex: 0,
        imagePath: "images/next.png",
      },
    ];
    renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sections={[
          {
            sourceId: "epub:book:0",
            title: "Current Chapter",
            nodes: pageNodes,
          },
          {
            sourceId: "epub:book:1",
            title: "Next Chapter",
            nodes: nextSectionNodes,
          },
        ]}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
        onVisiblePageChange={onVisiblePageChange}
      />,
    );

    act(() => {
      latestLegendListProps.onScroll?.({
        nativeEvent: {
          contentOffset: { y: 1700 },
          contentSize: { height: 2000 },
          layoutMeasurement: { height: 300 },
        },
      });
    });

    expect(onVisiblePageChange).toHaveBeenLastCalledWith({
      pageIndex: 0,
      pageCount: 1,
      sourceId: "epub:book:1",
    });
  });

  it("does not reuse old bottom geometry after appending a rendered section", () => {
    const onVisiblePageChange = vi.fn();
    const nextSectionNodes: NativeReadingNode[] = [
      {
        kind: "image",
        nodeId: "image:next",
        blockIndex: 0,
        pageIndex: 0,
        imagePath: "images/next.png",
      },
    ];
    const tree = renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sections={[
          {
            sourceId: "epub:book:0",
            title: "Current Chapter",
            nodes: pageNodes,
          },
        ]}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
        onVisiblePageChange={onVisiblePageChange}
      />,
    );

    act(() => {
      latestLegendListProps.onScroll?.({
        nativeEvent: {
          contentOffset: { y: 700 },
          contentSize: { height: 1000 },
          layoutMeasurement: { height: 300 },
        },
      });
    });
    const staleCurrentPage = latestLegendListProps.data[2];

    act(() => {
      tree.rerender(
        <NativePageReadingRenderer
          nodes={pageNodes}
          sections={[
            {
              sourceId: "epub:book:0",
              title: "Current Chapter",
              nodes: pageNodes,
            },
            {
              sourceId: "epub:book:1",
              title: "Next Chapter",
              nodes: nextSectionNodes,
            },
          ]}
          sourceId="epub:book:0"
          baseUrl="https://api.test"
          onVisiblePageChange={onVisiblePageChange}
        />,
      );
    });
    onVisiblePageChange.mockClear();

    act(() => {
      latestLegendListProps.onViewableItemsChanged?.({
        viewableItems: [{ index: 2, item: staleCurrentPage }],
      });
    });
    expect(onVisiblePageChange).not.toHaveBeenCalledWith({
      pageIndex: 0,
      pageCount: 1,
      sourceId: "epub:book:1",
    });

    act(() => {
      latestLegendListProps.onContentSizeChange?.(0, 2000);
      latestLegendListProps.onScroll?.({
        nativeEvent: {
          contentOffset: { y: 1700 },
          contentSize: { height: 2000 },
          layoutMeasurement: { height: 300 },
        },
      });
    });
    expect(onVisiblePageChange).toHaveBeenLastCalledWith({
      pageIndex: 0,
      pageCount: 1,
      sourceId: "epub:book:1",
    });
  });

  it("preserves the section-aware current page when prepend leaves stale viewability indexes", () => {
    const rendererRef = React.createRef<NativePageReadingRendererHandle>();
    const onVisiblePageChange = vi.fn();
    const previousSectionNodes: NativeReadingNode[] = [
      {
        kind: "image",
        nodeId: "image:previous-0",
        blockIndex: 0,
        pageIndex: 0,
        imagePath: "images/previous-0.png",
      },
      {
        kind: "image",
        nodeId: "image:previous-1",
        blockIndex: 1,
        pageIndex: 1,
        imagePath: "images/previous-1.png",
      },
    ];
    const tree = renderTree(
      <NativePageReadingRenderer
        ref={rendererRef}
        nodes={pageNodes}
        sections={[
          {
            sourceId: "epub:book:0",
            title: "Current Chapter",
            nodes: pageNodes,
          },
        ]}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
        onVisiblePageChange={onVisiblePageChange}
      />,
    );

    act(() => {
      latestLegendListProps.onViewableItemsChanged?.({
        viewableItems: [{ index: 2, item: latestLegendListProps.data[2] }],
      });
    });
    expect(onVisiblePageChange).toHaveBeenLastCalledWith({
      pageIndex: 1,
      pageCount: 2,
      sourceId: "epub:book:0",
    });

    act(() => {
      tree.rerender(
        <NativePageReadingRenderer
          ref={rendererRef}
          nodes={pageNodes}
          sections={[
            {
              sourceId: "epub:book:-1",
              title: "Previous Chapter",
              nodes: previousSectionNodes,
            },
            {
              sourceId: "epub:book:0",
              title: "Current Chapter",
              nodes: pageNodes,
            },
          ]}
          sourceId="epub:book:0"
          baseUrl="https://api.test"
          onVisiblePageChange={onVisiblePageChange}
        />,
      );
    });
    onVisiblePageChange.mockClear();

    act(() => {
      rendererRef.current?.publishCurrentAnchor();
    });

    expect(onVisiblePageChange).toHaveBeenCalledWith({
      pageIndex: 1,
      pageCount: 2,
      sourceId: "epub:book:0",
    });
  });

  it("reports the final page section-local index when the viewport reaches the true bottom of a section", () => {
    const onVisiblePageChange = vi.fn();
    const sectionNodes: NativeReadingNode[] = [
      {
        kind: "article-header",
        nodeId: "article-header",
        blockIndex: -1,
        title: "Multi-image chapter",
      },
      {
        kind: "image",
        nodeId: "image:0",
        blockIndex: 0,
        pageIndex: 0,
        imagePath: "images/p1.png",
      },
      {
        kind: "image",
        nodeId: "image:1",
        blockIndex: 1,
        pageIndex: 1,
        imagePath: "images/p2.png",
      },
      {
        kind: "image",
        nodeId: "image:2",
        blockIndex: 2,
        pageIndex: 2,
        imagePath: "images/p3.png",
      },
    ];

    renderTree(
      <NativePageReadingRenderer
        nodes={sectionNodes}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
        onVisiblePageChange={onVisiblePageChange}
      />,
    );

    act(() => {
      latestLegendListProps.onScroll?.({
        nativeEvent: { contentOffset: { y: 720 } },
      });
      latestLegendListProps.onViewableItemsChanged?.({
        viewableItems: [{ index: 3, item: sectionNodes[3] }],
      });
    });

    expect(onVisiblePageChange).toHaveBeenLastCalledWith({
      pageIndex: 2,
      pageCount: 3,
      sourceId: "epub:book:0",
    });
  });
});
