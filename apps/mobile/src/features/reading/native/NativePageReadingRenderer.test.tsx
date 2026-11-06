import React from "react";
import { act, fireEvent, render } from "@testing-library/react-native/pure";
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

vi.mock("expo-router", () => ({
  useNavigation: () => ({
    isFocused: () => true,
    addListener: () => () => {},
  }),
}));

vi.mock("react-native", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-native")>();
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
    ...actual,
    ActivityIndicator: createHostComponent("ActivityIndicator"),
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

vi.mock("react-native-gesture-handler", async () => {
  return await import("../../../test/reactNativeGestureHandlerMock");
});

vi.mock("react-native-reanimated", async () => {
  const React = await import("react");
  const { Text, View } = await import("react-native");

  return {
    default: {
      Text,
      View,
      createAnimatedComponent: (component: unknown) => component,
    },
    runOnJS: (callback: (...args: unknown[]) => unknown) => callback,
    useAnimatedProps: (factory: () => Record<string, unknown>) => ({
      ...factory(),
      __animatedPropsFactory: factory,
    }),
    useAnimatedStyle: (factory: () => unknown) => factory(),
    useSharedValue: (value: unknown) => React.useRef({ value }).current,
    withTiming: (value: unknown) => value,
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
  latestLegendListProps = undefined;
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

const flattenStyle = (style: unknown): Record<string, unknown> => {
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.filter(Boolean).map(flattenStyle));
  }
  return (style || {}) as Record<string, unknown>;
};

const createDeferred = <Value,>() => {
  let resolve!: (value: Value) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<Value>((resolvePromise, rejectPromise) => {
    resolve = resolvePromise;
    reject = rejectPromise;
  });
  return { promise, reject, resolve };
};

const getContinuationPanGesture = () => {
  const simultaneousGesture = latestLegendListProps?.gesture;
  const panGesture = simultaneousGesture?.__gestures?.find(
    (gesture: any) => gesture?.__type === "Pan",
  );
  if (!panGesture) {
    throw new Error("Continuation pan gesture was not registered");
  }
  return panGesture;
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
  it("uses the same artifact revision for displayed and prefetched images", () => {
    const revision = "a".repeat(64);
    const result = renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sourceId="epub:book@u8:0"
        baseUrl="https://reader.test"
        documentRevision={revision}
      />,
    );
    expect(result.getByLabelText("Page four").props.source.uri).toContain(
      `document_revision=${revision}`,
    );
    expect(mockImagePrefetch).toHaveBeenCalledWith(
      expect.stringContaining(`document_revision=${revision}`),
    );
  });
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
    expect(flattenStyle(image.props.style)).toMatchObject({
      aspectRatio: 1200 / 1800,
    });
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
    expect(flattenStyle(image.props.style)).toMatchObject({
      aspectRatio: 2 / 3,
    });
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

  it("enables LegendList recycling and a page-sized initial estimate", () => {
    renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
      />,
    );

    expect(latestLegendListProps.recycleItems).toBe(true);
    expect(latestLegendListProps.estimatedItemSize).toBe(620);
    expect(
      latestLegendListProps.getItemType(latestLegendListProps.data[0]),
    ).toBe("article-header");
    expect(
      latestLegendListProps.getItemType(latestLegendListProps.data[1]),
    ).toBe("image");
    expect(latestLegendListProps.getEstimatedItemSize).toBeUndefined();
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
    const onNavigateToSection = vi.fn();
    const screen = renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sourceId="epub:book:1"
        baseUrl="https://api.test"
        previousSection={{ title: "Previous Chapter", sourceId: "epub:book:0" }}
        nextSection={{ title: "Next Chapter", sourceId: "epub:book:2" }}
        onNavigateToSection={onNavigateToSection}
      />,
    );

    expect(screen.getByText("Previous section")).toBeTruthy();
    expect(screen.getByText("Previous Chapter")).toBeTruthy();
    expect(screen.queryByText("Pull up to continue")).toBeNull();
    expect(screen.getByText("↑")).toBeTruthy();
    expect(screen.getByText("Next section")).toBeTruthy();
    expect(screen.getByText("Next Chapter")).toBeTruthy();
    expect(
      flattenStyle(latestLegendListProps.contentContainerStyle).paddingBottom,
    ).toBe(24);
    expect(
      screen.queryByText("At the end, swipe up once more — or tap here."),
    ).toBeNull();
    expect(
      latestLegendListProps.data.filter((item: any) => item.kind === "image"),
    ).toHaveLength(2);

    fireEvent.press(
      screen.getByLabelText("Previous section: Previous Chapter"),
    );
    expect(onNavigateToSection).toHaveBeenCalledWith("epub:book:0");
  });

  it("navigates to the next section after a deliberate extra upward pull at the true bottom", async () => {
    const onNavigateToSection = vi.fn();
    const screen = renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sourceId="epub:book:1"
        baseUrl="https://api.test"
        nextSection={{ title: "Next Chapter", sourceId: "epub:book:2" }}
        onNavigateToSection={onNavigateToSection}
      />,
    );

    act(() => {
      latestLegendListProps.onLayout?.({
        nativeEvent: { layout: { height: 600 } },
      });
      latestLegendListProps.onContentSizeChange?.(0, 1000);
      latestLegendListProps.onScroll?.({
        nativeEvent: {
          contentOffset: { y: 400 },
          contentSize: { height: 1000 },
          layoutMeasurement: { height: 600 },
        },
      });
    });

    const panGesture = getContinuationPanGesture();
    act(() => {
      panGesture.__handlers.onBegin?.();
      panGesture.__handlers.onUpdate?.({
        translationX: 0,
        translationY: -52,
      });
      panGesture.__handlers.onEnd?.({}, true);
      panGesture.__handlers.onFinalize?.();
    });
    expect(onNavigateToSection).not.toHaveBeenCalled();

    act(() => {
      panGesture.__handlers.onBegin?.();
      panGesture.__handlers.onUpdate?.({
        translationX: 0,
        translationY: -110,
      });
      latestLegendListProps.onTouchCancel?.();
    });
    const progressRing = screen.getByTestId(
      "page-reading-next-section-pull-progress-ring",
    );
    expect(
      progressRing.props.animatedProps.__animatedPropsFactory(),
    ).toMatchObject({ opacity: 1, strokeDashoffset: 0 });
    expect(onNavigateToSection).not.toHaveBeenCalled();

    await act(async () => {
      panGesture.__handlers.onEnd?.({}, true);
      panGesture.__handlers.onFinalize?.();
      await Promise.resolve();
    });

    expect(onNavigateToSection).toHaveBeenCalledWith("epub:book:2");
  });

  it("supports the same extra pull when the whole one-page chapter fits the viewport", async () => {
    const onNavigateToSection = vi.fn();
    renderTree(
      <NativePageReadingRenderer
        nodes={[pageNodes[0], pageNodes[1]]}
        sourceId="epub:book:1"
        baseUrl="https://api.test"
        nextSection={{ title: "Next Chapter", sourceId: "epub:book:2" }}
        onNavigateToSection={onNavigateToSection}
      />,
    );

    act(() => {
      latestLegendListProps.onLayout?.({
        nativeEvent: { layout: { height: 700 } },
      });
      latestLegendListProps.onContentSizeChange?.(0, 640);
    });

    const panGesture = getContinuationPanGesture();
    await act(async () => {
      panGesture.__handlers.onBegin?.();
      panGesture.__handlers.onUpdate?.({
        translationX: 0,
        translationY: -110,
      });
      panGesture.__handlers.onEnd?.({}, true);
      panGesture.__handlers.onFinalize?.();
      await Promise.resolve();
    });

    expect(onNavigateToSection).toHaveBeenCalledWith("epub:book:2");
  });

  it("offers tap-to-continue fallback with loading feedback and retry", async () => {
    const firstAttempt = createDeferred<void>();
    const onNavigateToSection = vi
      .fn<(sourceId: string) => Promise<void>>()
      .mockImplementationOnce(() => firstAttempt.promise)
      .mockResolvedValueOnce(undefined);
    const screen = renderTree(
      <NativePageReadingRenderer
        nodes={pageNodes}
        sourceId="epub:book:1"
        baseUrl="https://api.test"
        nextSection={{ title: "Next Chapter", sourceId: "epub:book:2" }}
        onNavigateToSection={onNavigateToSection}
      />,
    );

    act(() => {
      fireEvent.press(screen.getByTestId("page-reading-next-section-trigger"));
    });
    expect(screen.getByText("Opening next section…")).toBeTruthy();

    await act(async () => {
      firstAttempt.reject(new Error("navigation failed"));
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(screen.getByText("Couldn’t open next section")).toBeTruthy();

    await act(async () => {
      fireEvent.press(screen.getByTestId("page-reading-next-section-trigger"));
      await Promise.resolve();
    });

    expect(onNavigateToSection).toHaveBeenCalledTimes(2);
    expect(screen.getByText("Opening next section…")).toBeTruthy();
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

  it("requires the visible image to load, not an adjacent preload or a page position", () => {
    const onReady = vi.fn();
    const nodes = pageNodes.map((node) =>
      node.kind === "image" && node.blockIndex === 7
        ? { ...node, alt: "Page seven" }
        : node,
    );
    const view = renderTree(
      <NativePageReadingRenderer
        nodes={nodes}
        sourceId="epub:book:0"
        baseUrl="https://api.test"
        onVisiblePageReadyChange={onReady}
      />,
    );
    act(() =>
      latestLegendListProps.onViewableItemsChanged({
        viewableItems: [{ index: 1, item: nodes[1] }],
      }),
    );
    expect(onReady).toHaveBeenLastCalledWith({
      sourceId: "epub:book:0",
      pageIndex: 0,
      pageCount: 2,
      ready: false,
    });
    fireEvent(view.getByLabelText("Page seven"), "load");
    expect(onReady).not.toHaveBeenCalledWith(
      expect.objectContaining({ ready: true }),
    );
    fireEvent(view.getByLabelText("Page four"), "load");
    expect(onReady).toHaveBeenLastCalledWith({
      sourceId: "epub:book:0",
      pageIndex: 0,
      pageCount: 2,
      ready: true,
    });
    act(() =>
      latestLegendListProps.onViewableItemsChanged({
        viewableItems: [{ index: 2, item: nodes[2] }],
      }),
    );
    expect(onReady).toHaveBeenLastCalledWith({
      sourceId: "epub:book:0",
      pageIndex: 1,
      pageCount: 2,
      ready: true,
    });
    fireEvent(view.getByLabelText("Page seven"), "error");
    expect(onReady).toHaveBeenLastCalledWith({
      sourceId: "epub:book:0",
      pageIndex: 1,
      pageCount: 2,
      ready: false,
    });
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
