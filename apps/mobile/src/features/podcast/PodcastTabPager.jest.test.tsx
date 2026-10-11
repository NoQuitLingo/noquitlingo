import React, { useState } from "react";
import {
  Animated,
  I18nManager,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
} from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Library } from "lucide-react-native";
import { PodcastTabPager } from "./PodcastTabPager";
import type { PodcastTopTab } from "./podcastHomeHelpers";

jest.mock("lucide-react-native", () => ({ Library: () => null }));

let mockNativeOffset: { value: number };
const mockNativeReaction = jest.fn();
jest.mock("react-native-reanimated", () => {
  const React = require("react");
  return {
    ...require("react-native-reanimated/mock"),
    useAnimatedRef: () => React.useRef(null),
    useSharedValue: (value: number) => React.useRef({ value }).current,
    useScrollOffset: (_ref: unknown, offset: { value: number }) =>
      (mockNativeOffset = offset),
    useAnimatedReaction: (...args: unknown[]) => mockNativeReaction(...args),
    scrollTo: (
      ref: { current: ScrollView },
      x: number,
      y: number,
      animated: boolean,
    ) => ref.current?.scrollTo({ x, y, animated }),
  };
});
function runNativeTabStripReaction() {
  const [prepare, react] = mockNativeReaction.mock.calls.at(-1)!;
  act(() => react(prepare(), null));
}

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
  commands.length = 0;
  mockNativeReaction.mockClear();
  jest.spyOn(ScrollView.prototype, "scrollTo").mockImplementation(function (
    this: ScrollView,
    options,
  ) {
    if (typeof options === "object") {
      commands.push({ id: this.props.testID, ...options });
      if (this.props.testID === "podcast-tab-pager")
        mockNativeOffset.value = options.x ?? 0;
    }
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
function scrollEvent(
  name: string,
  index: number,
  timeStamp = 0,
  velocity?: number,
) {
  fireEvent(screen.getByTestId("podcast-tab-pager"), name, {
    timeStamp,
    nativeEvent: {
      contentOffset: { x: index * 360 },
      ...(velocity == null ? {} : { velocity: { x: velocity } }),
    },
  });
}
function swipeTo(index: number, timeStamp = 10) {
  scrollEvent("scrollBeginDrag", index, timeStamp);
  scrollEvent("scrollEndDrag", index, timeStamp + 1);
  scrollEvent("momentumScrollEnd", index, timeStamp + 2);
}
const selected = (tab: string) =>
  expect(screen.getByRole("tab", { name: tab })).toBeSelected();

it("keeps translated tab labels in their natural casing", () => {
  render(<Hub />);

  const label = screen.getByTestId("podcast-tab-library-label");
  expect(StyleSheet.flatten(label.props.style).textTransform).toBeUndefined();
  expect(label).toHaveTextContent("library");
});

it("keeps native swipe qualification with inertia between fast and normal", () => {
  render(<Hub />);
  layoutPager();
  const pager = screen.getByTestId("podcast-tab-pager");
  expect(pager).toHaveProp("pagingEnabled", true);
  // Interval snapping commits even tiny directional flings; retain native paging.
  expect(pager.props.snapToInterval).toBeUndefined();
  expect(pager.props.decelerationRate).toBeGreaterThan(
    Platform.OS === "ios" ? 0.99 : 0.9,
  );
  expect(pager.props.decelerationRate).toBeLessThan(
    Platform.OS === "ios" ? 0.998 : 0.985,
  );
});

it("publishes native swipe selection without issuing a second scroll command", () => {
  render(<Hub />);
  layoutPager();
  fireEvent.changeText(screen.getByLabelText("library draft"), "retained");
  swipeTo(1);
  selected("search");
  expect(
    commands.filter((command) => command.id === "podcast-tab-pager"),
  ).toEqual([]);
  expect(screen.queryByLabelText("library draft")).toBeNull();
  fireEvent.press(screen.getByRole("tab", { name: "playlists" }));
  expect(screen.getByLabelText("playlists draft")).toBeTruthy();
  fireEvent.press(screen.getByRole("tab", { name: "library" }));
  expect(screen.getByLabelText("library draft")).toHaveProp(
    "value",
    "retained",
  );
});

it.each([false, true])(
  "drives label and icon highlights from native scroll before JS selection settles (RTL=%s)",
  (rtl) => {
    const original = I18nManager.isRTL;
    I18nManager.isRTL = rtl;
    try {
      const events = jest.spyOn(Animated, "event");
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
      const [mapping, options] = events.mock.calls.at(-1)!;
      expect(options).toEqual({ useNativeDriver: true }); // No per-frame JS listener.
      const scrollX = (
        mapping[0] as { nativeEvent: { contentOffset: { x: Animated.Value } } }
      ).nativeEvent.contentOffset.x;
      const highlightFor = (tab: string, part = "") =>
        screen
          .UNSAFE_getAllByType(Animated.View)
          .find(
            (node) =>
              node.props.testID === `podcast-tab-${tab}-${part}highlight`,
          )!;
      const opacityFor = (tab: string) => {
        const icon = StyleSheet.flatten(highlightFor(tab).props.style).opacity;
        const label = StyleSheet.flatten(
          highlightFor(tab, "label-").props.style,
        ).opacity;
        expect(label).toBe(icon); // One native node paints both overlays.
        return label.__getValue();
      };
      // Static text colors avoid the iOS native Text color-update boundary.
      // This graph contract needs real native screenshot coverage as well.
      const label = screen.getByTestId("podcast-tab-library-label");
      const muted = StyleSheet.flatten(label.props.style).color;
      const highlight = highlightFor("library", "label-");
      const primary = StyleSheet.flatten(
        highlight.findByType(Text).props.style,
      ).color;
      expect(typeof muted).toBe("string");
      expect(typeof primary).toBe("string");
      expect(primary).not.toBe(muted);
      expect(highlight.props.accessibilityElementsHidden).toBe(true);
      expect(highlight.props.importantForAccessibility).toBe(
        "no-hide-descendants",
      );
      expect(highlight.props.pointerEvents).toBe("none");
      expect(opacityFor("library")).toBe(1);
      expect(opacityFor("search")).toBe(0);
      // React deliberately remains "library" while native passes through halfway.
      act(() => scrollX.setValue((rtl ? 3.5 : 0.5) * 360));
      expect(opacityFor("search")).toBe(0.5);
      expect(opacityFor("library")).toBe(0.5);
      act(() => scrollX.setValue((rtl ? 3 : 1) * 360));
      expect(opacityFor("search")).toBe(1);
      expect(opacityFor("library")).toBe(0);
      expect(onTabChange).not.toHaveBeenCalled();
      expect(screen.getByTestId("podcast-tab-pager")).toHaveProp(
        "pagingEnabled",
        true,
      );
    } finally {
      I18nManager.isRTL = original;
    }
  },
);

it("publishes a rapid A-to-B-to-A return even before React commits B", () => {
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
  swipeTo(1, 10);
  swipeTo(0, 20);
  expect(onTabChange.mock.calls.map(([tab]) => tab)).toEqual([
    "search",
    "library",
  ]);
  expect(
    commands.filter((command) => command.id === "podcast-tab-pager"),
  ).toEqual([]);
});

it("does not turn delayed selection acknowledgments into backward native commands", () => {
  const onTabChange = jest.fn();
  const props = {
    tabs,
    onTabChange,
    renderPage: (key: PodcastTopTab) => <Page tab={key} />,
  };
  const view = render(<PodcastTabPager {...props} activeTab="downloads" />);
  layoutPager();
  swipeTo(3, 10);
  swipeTo(4, 20);
  // Parent commits the older selection while native is already at Playlists.
  view.rerender(<PodcastTabPager {...props} activeTab="favorites" />);
  expect(
    commands.filter((command) => command.id === "podcast-tab-pager"),
  ).toEqual([]);
  view.rerender(<PodcastTabPager {...props} activeTab="playlists" />);
  expect(onTabChange.mock.calls.map(([tab]) => tab)).toEqual([
    "favorites",
    "playlists",
  ]);
  selected("playlists");
  // Only a new explicit navigation request may command a different page.
  const navigationRequest = { tab: "library" as const };
  view.rerender(
    <PodcastTabPager
      {...props}
      activeTab="library"
      navigationRequest={navigationRequest}
    />,
  );
  expect(
    commands.filter((command) => command.id === "podcast-tab-pager"),
  ).toEqual([{ id: "podcast-tab-pager", x: 0, animated: true }]);
  view.rerender(
    <PodcastTabPager
      {...props}
      activeTab="library"
      navigationRequest={navigationRequest}
    />,
  );
  expect(
    commands.filter((command) => command.id === "podcast-tab-pager"),
  ).toHaveLength(1);
});

it("allows a tap on the committed tab to cancel an uncommitted target", () => {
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
  fireEvent.press(screen.getByRole("tab", { name: "playlists" }));
  fireEvent.press(screen.getByRole("tab", { name: "library" }));
  expect(onTabChange.mock.calls.map(([tab]) => tab)).toEqual([
    "playlists",
    "library",
  ]);
  scrollEvent("momentumScrollEnd", 4);
  expect(onTabChange).toHaveBeenCalledTimes(2);
});

it("does not bounce Playlists back to Favorites after duplicate or interrupted settle events", () => {
  render(<Hub initial="downloads" />);
  layoutPager();
  swipeTo(3, 10);
  selected("favorites");
  scrollEvent("scrollBeginDrag", 3, 20);
  scrollEvent("momentumScrollEnd", 3, 15); // delayed completion of the prior swipe
  scrollEvent("scrollEndDrag", 4, 21);
  scrollEvent("momentumScrollEnd", 3, 19); // predates the new gesture
  scrollEvent("momentumScrollEnd", 4, 22);
  selected("playlists");
  scrollEvent("momentumScrollEnd", 3, 23); // duplicate with no current motion owner
  selected("playlists");
  expect(
    commands.filter((command) => command.id === "podcast-tab-pager"),
  ).toEqual([]);
});

it("accepts only the latest tab-tap target while a programmatic scroll is settling", () => {
  render(<Hub />);
  layoutPager();
  fireEvent.press(screen.getByRole("tab", { name: "favorites" }));
  fireEvent.press(screen.getByRole("tab", { name: "playlists" }));
  scrollEvent("momentumScrollEnd", 3);
  selected("playlists");
  scrollEvent("momentumScrollEnd", 4);
  scrollEvent("momentumScrollEnd", 3);
  selected("playlists");
  expect(
    commands
      .filter((command) => command.id === "podcast-tab-pager")
      .map((command) => command.x),
  ).toEqual([1080, 1440]);
});

it("handles releases without momentum and ignores off-page/out-of-range settle events", () => {
  render(<Hub initial="downloads" />);
  layoutPager();
  scrollEvent("scrollBeginDrag", 2);
  scrollEvent("scrollEndDrag", 3, 0, 0);
  selected("favorites");
  swipeTo(3.4);
  selected("favorites");
  swipeTo(20);
  selected("favorites");
});

it("scrolls Favorites into view after late native content measurement, including resize", () => {
  render(<Hub />);
  const strip = screen.getByTestId("podcast-tab-strip");
  fireEvent.press(screen.getByRole("tab", { name: "favorites" }));
  fireEvent(strip, "layout", { nativeEvent: { layout: { width: 300 } } });
  keys.forEach((key, index) =>
    fireEvent(screen.getByTestId(`podcast-tab-${key}`), "layout", {
      nativeEvent: { layout: { x: index * 100, width: 100 } },
    }),
  );
  expect(
    commands.filter((command) => command.id === "podcast-tab-strip"),
  ).toEqual([]);
  fireEvent(strip, "contentSizeChange", 500, 44);
  runNativeTabStripReaction();
  expect(commands.at(-1)).toMatchObject({ id: "podcast-tab-strip", x: 200 });
  fireEvent(strip, "layout", { nativeEvent: { layout: { width: 200 } } });
  runNativeTabStripReaction();
  expect(commands.at(-1)).toMatchObject({ id: "podcast-tab-strip", x: 250 });
});

it("keeps the target tab in view on the UI thread while React selection is delayed", () => {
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
  const strip = screen.getByTestId("podcast-tab-strip");
  fireEvent(strip, "layout", { nativeEvent: { layout: { width: 300 } } });
  keys.forEach((key, index) =>
    fireEvent(screen.getByTestId(`podcast-tab-${key}`), "layout", {
      nativeEvent: { layout: { x: index * 100, width: 100 } },
    }),
  );
  mockNativeOffset.value = 4 * 360;
  runNativeTabStripReaction();
  expect(
    commands.filter((command) => command.id === "podcast-tab-strip"),
  ).toEqual([]);
  fireEvent(strip, "contentSizeChange", 500, 44);
  runNativeTabStripReaction();
  expect(commands.at(-1)).toMatchObject({
    id: "podcast-tab-strip",
    x: 200,
    animated: false,
  });
  expect(onTabChange).not.toHaveBeenCalled();
});

it("does not rerender list bodies for each tab-bar measurement", () => {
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
