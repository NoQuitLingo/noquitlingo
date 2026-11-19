import React, { useState } from "react";
import {
  AccessibilityInfo,
  I18nManager,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
} from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { withSpring } from "react-native-reanimated";
import * as Worklets from "react-native-worklets";
import { Library } from "lucide-react-native";
import { PodcastTabPager } from "./PodcastTabPager";
import type { PodcastTopTab } from "./podcastHomeHelpers";

jest.mock("lucide-react-native", () => ({ Library: () => null }));
jest.mock("react-native-gesture-handler", () =>
  require("../../test/reactNativeGestureHandlerMock"),
);

let mockPosition: { value: number } | undefined;
const mockNativeReaction = jest.fn();
const mockNativeScroll = jest.fn();
const mockRN: Array<() => void> = [];
const mockSprings: Array<(finished: boolean) => void> = [];
jest.mock("react-native-reanimated", () => {
  const React = require("react");
  return {
    ...require("react-native-reanimated/mock"),
    useAnimatedRef: () => React.useRef(null),
    useSharedValue: (value: number) => {
      const ref = React.useRef({ value });
      mockPosition ??= ref.current;
      return ref.current;
    },
    useAnimatedStyle: (factory: () => unknown) => ({
      __animatedStyleFactory: factory,
    }),
    useAnimatedReaction: (...args: unknown[]) => mockNativeReaction(...args),
    useAnimatedScrollHandler: (handlers: unknown) => {
      mockNativeScroll(handlers);
      return () => {};
    },
    cancelAnimation: jest.fn(),
    runOnUI: (fn: unknown) => fn,
    withSpring: jest.fn(
      (
        target: number,
        _config: unknown,
        complete: (finished: boolean) => void,
      ) => {
        mockSprings.push(complete);
        return target;
      },
    ),
    scrollTo: (
      ref: { current: ScrollView },
      x: number,
      y: number,
      animated: boolean,
    ) => ref.current?.scrollTo({ x, y, animated }),
  };
});

const keys: PodcastTopTab[] = [
  "library",
  "search",
  "downloads",
  "favorites",
  "playlists",
];
const tabs = keys.map((key) => ({ key, label: key, Icon: Library }));
const commands: Array<{ id?: string; x?: number; animated?: boolean }> = [];
beforeEach(() => {
  mockPosition = undefined;
  mockRN.length = 0;
  mockSprings.length = 0;
  commands.length = 0;
  jest.clearAllMocks();
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(false);
  jest.spyOn(Worklets, "scheduleOnRN").mockImplementation((fn, ...args) => {
    mockRN.push(() => fn(...args));
  });
  jest.spyOn(ScrollView.prototype, "scrollTo").mockImplementation(function (
    this: ScrollView,
    options,
  ) {
    if (typeof options === "object")
      commands.push({ id: this.props.testID, ...options });
  });
});
afterEach(async () => {
  await act(async () => {}); // Flush the native reduced-motion preference read.
  jest.restoreAllMocks();
});

function Page({ tab }: { tab: PodcastTopTab }) {
  const [text, setText] = useState("");
  return (
    <TextInput
      accessibilityLabel={`${tab} draft`}
      value={text}
      onChangeText={setText}
    />
  );
}
function Hub({ initial = "library" }: { initial?: PodcastTopTab }) {
  const [tab, setTab] = useState(initial);
  return (
    <PodcastTabPager
      tabs={tabs}
      activeTab={tab}
      onTabChange={setTab}
      renderPage={(key) => <Page tab={key} />}
    />
  );
}
function layoutPager() {
  fireEvent(screen.getByTestId("podcast-tab-viewport"), "layout", {
    nativeEvent: { layout: { width: 360 } },
  });
  commands.length = 0;
}
function layoutTabs(rtl = false) {
  const physicalKeys = rtl ? [...keys].reverse() : keys;
  const widths = [90, 78, 130, 106, 84];
  let x = 0;
  physicalKeys.forEach((key, index) => {
    fireEvent(screen.getByTestId(`podcast-tab-${key}`), "layout", {
      nativeEvent: { layout: { x, width: widths[index] } },
    });
    x += widths[index];
  });
}
function indicatorGeometry() {
  const style = StyleSheet.flatten(
    screen.getByTestId("podcast-tab-indicator").props.style,
  );
  const transform = style.__animatedStyleFactory().transform;
  const translateX = transform.find(
    (part: { translateX?: number }) => "translateX" in part,
  ).translateX;
  const scaleX = transform.find(
    (part: { scaleX?: number }) => "scaleX" in part,
  ).scaleX;
  return { width: style.width * scaleX, center: translateX + style.width / 2 };
}
function pan() {
  return screen.getByTestId("podcast-tab-pager").props.gesture.__handlers as {
    onStart: () => void;
    onUpdate: (event: { translationX: number }) => void;
    onEnd: (event: { velocityX: number }, success: boolean) => void;
    onFinalize: () => void;
  };
}
function releaseTo(index: number, velocityX = 0) {
  const gesture = pan();
  const translationX = (mockPosition!.value - index) * 360;
  act(() => {
    gesture.onStart();
    gesture.onUpdate({ translationX });
    gesture.onEnd({ velocityX }, true);
    gesture.onFinalize();
  });
}
function flushRN() {
  act(() => {
    while (mockRN.length) mockRN.shift()!();
  });
}
function finish(index = mockSprings.length - 1) {
  act(() => mockSprings[index](true));
  flushRN();
}
function swipeTo(index: number) {
  releaseTo(index);
  finish();
}
const selected = (tab: string) =>
  expect(screen.getByRole("tab", { name: tab })).toBeSelected();

it("keeps translated tab labels in their natural casing", () => {
  render(<Hub />);
  const label = screen.getByTestId("podcast-tab-library-label");
  expect(StyleSheet.flatten(label.props.style).textTransform).toBeUndefined();
  expect(label).toHaveTextContent("library");
});

it("carries release velocity from finger tracking into one spring, without waiting for React", () => {
  render(<Hub />);
  layoutPager();
  const gesture = pan();
  act(() => {
    gesture.onStart();
    gesture.onUpdate({ translationX: -72 });
  });
  expect(mockPosition!.value).toBeCloseTo(0.2);
  selected("library");
  act(() => {
    gesture.onEnd({ velocityX: -720 }, true);
    gesture.onFinalize();
  });
  expect(withSpring).toHaveBeenLastCalledWith(
    1,
    expect.objectContaining({ velocity: 2, overshootClamping: true }),
    expect.any(Function),
  );
  selected("library");
  finish();
  selected("search");
  expect(withSpring).toHaveBeenCalledTimes(1); // No acknowledgment animation.
  expect(commands).toEqual([]);
});

it("accepts deliberate short drags and flicks, but returns tiny movements and cancellations", () => {
  render(<Hub />);
  layoutPager();
  releaseTo(0.4);
  finish();
  selected("search");
  releaseTo(1.05, -600);
  finish();
  selected("downloads");
  releaseTo(2.08);
  finish();
  selected("downloads");
  const gesture = pan();
  act(() => {
    gesture.onStart();
    gesture.onUpdate({ translationX: -180 });
    gesture.onFinalize();
  });
  finish();
  selected("downloads");
  fireEvent.press(screen.getByRole("tab", { name: "library" }));
  releaseTo(-0.4, 600);
  finish();
  selected("library");
  expect(mockPosition!.value).toBe(0);
});

it("retains drafts while hidden and selects tap targets immediately", () => {
  render(<Hub />);
  layoutPager();
  fireEvent.changeText(screen.getByLabelText("library draft"), "retained");
  swipeTo(1);
  selected("search");
  expect(screen.queryByLabelText("library draft")).toBeNull();
  fireEvent.press(screen.getByRole("tab", { name: "playlists" }));
  selected("playlists");
  expect(screen.getByLabelText("playlists draft")).toBeTruthy();
  fireEvent.press(screen.getByRole("tab", { name: "library" }));
  expect(screen.getByLabelText("library draft")).toHaveProp(
    "value",
    "retained",
  );
});

it.each([false, true])(
  "drives static-color label/icon overlays from UI motion before React selection (RTL=%s)",
  (rtl) => {
    const original = I18nManager.isRTL;
    I18nManager.isRTL = rtl;
    try {
      const onTabChange = jest.fn();
      render(
        <PodcastTabPager
          tabs={tabs}
          activeTab="library"
          onTabChange={onTabChange}
          renderPage={(key) => <Page tab={key} />}
        />,
      );
      layoutPager();
      const highlightFor = (tab: string, part = "") =>
        screen.getByTestId(`podcast-tab-${tab}-${part}highlight`, {
          includeHiddenElements: true,
        });
      const opacityFor = (tab: string) => {
        const icon = highlightFor(tab).props.style[1];
        const label = highlightFor(tab, "label-").props.style[1];
        expect(label).toBe(icon);
        return label.__animatedStyleFactory().opacity;
      };
      const label = screen.getByTestId("podcast-tab-library-label");
      const muted = StyleSheet.flatten(label.props.style).color;
      const highlight = highlightFor("library", "label-");
      const primary = StyleSheet.flatten(
        highlight.findByType(Text).props.style,
      ).color;
      expect(primary).not.toBe(muted);
      expect(highlight.props.accessibilityElementsHidden).toBe(true);
      expect(highlight.props.importantForAccessibility).toBe(
        "no-hide-descendants",
      );
      expect(highlight.props.pointerEvents).toBe("none");
      expect(opacityFor("library")).toBe(1);
      act(() => {
        mockPosition!.value = rtl ? 3.5 : 0.5;
      });
      expect(opacityFor("library")).toBe(0.5);
      expect(opacityFor("search")).toBe(0.5);
      act(() => {
        mockPosition!.value = rtl ? 3 : 1;
      });
      expect(opacityFor("search")).toBe(1);
      expect(opacityFor("library")).toBe(0);
      expect(onTabChange).not.toHaveBeenCalled();
    } finally {
      I18nManager.isRTL = original;
    }
  },
);

it.each([false, true])(
  "keeps variable width and position on the same progress through rapid swipes (RTL=%s)",
  async (rtl) => {
    const original = I18nManager.isRTL;
    I18nManager.isRTL = rtl;
    try {
      render(<Hub initial={rtl ? "playlists" : "library"} />);
      layoutPager();
      await act(async () => {});
      layoutTabs(rtl);
      expect(indicatorGeometry()).toEqual({ width: 90, center: 45 });
      const gesture = pan();
      act(() => gesture.onStart());
      // Real target widths/centers across unequal tabs and a rapid reversal.
      for (const [page, width, center] of [
        [0.5, 84, 87],
        [1.5, 104, 181],
        [2.5, 118, 292],
        [3.5, 95, 398.5],
        [4, 84, 446],
        [3.25, 100.5, 374.75],
        [1.25, 91, 155],
        [0, 90, 45],
      ]) {
        act(() => gesture.onUpdate({ translationX: -page * 360 }));
        const geometry = indicatorGeometry();
        expect(geometry.width).toBeCloseTo(width);
        expect(geometry.center).toBeCloseTo(center);
      }
      expect(indicatorGeometry()).toEqual({ width: 90, center: 45 });
    } finally {
      I18nManager.isRTL = original;
    }
  },
);

it.each([false, true])(
  "does not recoil when native strip scrolling trails rapid pager motion (RTL=%s)",
  (rtl) => {
    const original = I18nManager.isRTL;
    I18nManager.isRTL = rtl;
    try {
      render(<Hub initial={rtl ? "playlists" : "library"} />);
      layoutPager();
      layoutTabs(rtl);
      const strip = screen.getByTestId("podcast-tab-strip");
      fireEvent(strip, "layout", { nativeEvent: { layout: { width: 300 } } });
      fireEvent(strip, "contentSizeChange", 488, 44);
      // An overlay must not inherit the native ScrollView's independently
      // painted offset as well as its own pager-driven transform.
      expect(
        strip.findAllByProps({ testID: "podcast-tab-indicator" }),
      ).toHaveLength(0);
      const [prepare, react] = mockNativeReaction.mock.calls.at(-1)!;
      const scroll = mockNativeScroll.mock.calls.at(-1)![0];
      let previous = null;
      const syncStrip = () => {
        const next = prepare();
        react(next, previous);
        previous = next;
      };
      const gesture = pan();
      act(() => gesture.onStart());
      for (const [page, width, center, offset] of [
        [1, 78, 129, 0],
        [1.5, 104, 150, 31],
        [2, 130, 150, 83],
        [2.5, 118, 150, 142],
        [3, 106, 163, 188],
        [3.5, 95, 210.5, 188],
        [1.25, 91, 150, 5],
      ]) {
        act(() => {
          gesture.onUpdate({ translationX: -page * 360 });
          syncStrip();
          // A stale scroll event must not pull the underline backward.
          scroll.onScroll({ contentOffset: { x: 80 } });
        });
        expect(indicatorGeometry()).toEqual({ width, center });
        expect(commands.at(-1)).toMatchObject({ x: offset, animated: false });
      }
      act(() => {
        scroll.onBeginDrag({ contentOffset: { x: 80 } });
        scroll.onScroll({ contentOffset: { x: 90 } });
        syncStrip(); // Idle page: leave manual strip scrolling alone.
      });
      expect(indicatorGeometry().center).toBe(65);
      act(() => scroll.onScroll({ contentOffset: { x: 110 } }));
      expect(indicatorGeometry().center).toBe(45); // Also follows momentum.
      act(() => {
        gesture.onUpdate({ translationX: -1.5 * 360 });
        syncStrip();
        scroll.onScroll({ contentOffset: { x: 110 } });
      });
      expect(indicatorGeometry()).toEqual({ width: 104, center: 150 });
    } finally {
      I18nManager.isRTL = original;
    }
  },
);

it("publishes A-to-B-to-A even before React commits B", () => {
  const onTabChange = jest.fn();
  render(
    <PodcastTabPager
      tabs={tabs}
      activeTab="library"
      onTabChange={onTabChange}
      renderPage={(key) => <Page tab={key} />}
    />,
  );
  layoutPager();
  swipeTo(1);
  swipeTo(0);
  expect(onTabChange.mock.calls.map(([tab]) => tab)).toEqual([
    "search",
    "library",
  ]);
});

it("does not turn delayed selection acknowledgments into backward motion", () => {
  const onTabChange = jest.fn();
  const props = {
    tabs,
    onTabChange,
    renderPage: (key: PodcastTopTab) => <Page tab={key} />,
  };
  const view = render(<PodcastTabPager {...props} activeTab="downloads" />);
  layoutPager();
  swipeTo(3);
  swipeTo(4);
  view.rerender(<PodcastTabPager {...props} activeTab="favorites" />);
  view.rerender(<PodcastTabPager {...props} activeTab="playlists" />);
  expect(withSpring).toHaveBeenCalledTimes(2);
  const navigationRequest = { tab: "library" as const };
  view.rerender(
    <PodcastTabPager
      {...props}
      activeTab="library"
      navigationRequest={navigationRequest}
    />,
  );
  expect(withSpring).toHaveBeenCalledTimes(3);
  expect(mockPosition!.value).toBe(0);
  view.rerender(
    <PodcastTabPager
      {...props}
      activeTab="library"
      navigationRequest={navigationRequest}
    />,
  );
  expect(withSpring).toHaveBeenCalledTimes(3);
});

it("starts interrupted swipes at the painted position and rejects obsolete completions", () => {
  render(<Hub />);
  layoutPager();
  releaseTo(1);
  mockPosition!.value = 0.4;
  const gesture = pan();
  act(() => {
    gesture.onStart();
    gesture.onUpdate({ translationX: 36 });
  });
  expect(mockPosition!.value).toBeCloseTo(0.3);
  finish(0);
  selected("library");
  act(() => gesture.onEnd({ velocityX: 600 }, true));
  finish();
  selected("library");
});

it("returns to the current page when a fling reverses a partial drag, without skipping backward", () => {
  render(<Hub initial="downloads" />);
  layoutPager();
  const gesture = pan();
  act(() => {
    gesture.onStart();
    gesture.onUpdate({ translationX: -288 });
    gesture.onEnd({ velocityX: 720 }, true);
    gesture.onFinalize();
  });
  finish();
  selected("downloads");
  expect(withSpring).toHaveBeenLastCalledWith(
    2,
    expect.objectContaining({ velocity: -2 }),
    expect.any(Function),
  );
});

it("lets a tap on the committed tab defeat queued acknowledgments and active drags", () => {
  render(<Hub />);
  layoutPager();
  releaseTo(1);
  act(() => mockSprings[0](true)); // Completion is queued on RN, not delivered yet.
  const gesture = pan();
  act(() => gesture.onStart());
  fireEvent.press(screen.getByRole("tab", { name: "library" }));
  act(() => gesture.onEnd({ velocityX: -1000 }, true));
  flushRN();
  finish();
  selected("library");
  expect(mockPosition!.value).toBe(0);
  expect(withSpring).toHaveBeenCalledTimes(2);
});

it("preserves an unacknowledged native destination through resize", () => {
  render(<Hub />);
  layoutPager();
  releaseTo(1);
  fireEvent(screen.getByTestId("podcast-tab-viewport"), "layout", {
    nativeEvent: { layout: { width: 480 } },
  });
  flushRN();
  finish(0);
  selected("search");
  expect(mockPosition!.value).toBe(1);
});

it("centers the strip on UI position after late measurements and resize", () => {
  render(<Hub />);
  layoutPager();
  const strip = screen.getByTestId("podcast-tab-strip");
  fireEvent(strip, "layout", { nativeEvent: { layout: { width: 300 } } });
  keys.forEach((key, index) =>
    fireEvent(screen.getByTestId(`podcast-tab-${key}`), "layout", {
      nativeEvent: { layout: { x: index * 100, width: 100 } },
    }),
  );
  mockPosition!.value = 3;
  const runReaction = () => {
    const [prepare, react] = mockNativeReaction.mock.calls.at(-1)!;
    act(() => react(prepare(), null));
  };
  runReaction();
  expect(commands).toEqual([]);
  fireEvent(strip, "contentSizeChange", 500, 44);
  runReaction();
  expect(commands.at(-1)).toMatchObject({
    id: "podcast-tab-strip",
    x: 200,
    animated: false,
  });
  fireEvent(strip, "layout", { nativeEvent: { layout: { width: 200 } } });
  runReaction();
  expect(commands.at(-1)).toMatchObject({ id: "podcast-tab-strip", x: 250 });
});

it("does not rerender page bodies for tab-bar measurements", () => {
  const renderPage = jest.fn((key: PodcastTopTab) => <Page tab={key} />);
  render(
    <PodcastTabPager
      tabs={tabs}
      activeTab="library"
      onTabChange={jest.fn()}
      renderPage={renderPage}
    />,
  );
  const initialRenders = renderPage.mock.calls.length;
  keys.forEach((key, index) =>
    fireEvent(screen.getByTestId(`podcast-tab-${key}`), "layout", {
      nativeEvent: { layout: { x: index * 100, width: 100 } },
    }),
  );
  expect(renderPage).toHaveBeenCalledTimes(initialRenders);
});

it("maps physical swipe pages to logical tabs in RTL", () => {
  const original = I18nManager.isRTL;
  I18nManager.isRTL = true;
  try {
    render(<Hub />);
    layoutPager();
    swipeTo(3);
    selected("search");
  } finally {
    I18nManager.isRTL = original;
  }
});

it("honors reduced motion for both swipes and tab presses", async () => {
  jest
    .spyOn(AccessibilityInfo, "isReduceMotionEnabled")
    .mockResolvedValue(true);
  render(<Hub />);
  layoutPager();
  await act(async () => {});
  releaseTo(1);
  flushRN();
  selected("search");
  fireEvent.press(screen.getByRole("tab", { name: "library" }));
  selected("library");
  expect(withSpring).not.toHaveBeenCalled();
});
