import React, { useState } from "react";
import {
  Animated,
  I18nManager,
  ScrollView,
  StyleSheet,
  TextInput,
} from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { Library } from "lucide-react-native";
import { PodcastTabPager } from "./PodcastTabPager";
import type { PodcastTopTab } from "./podcastHomeHelpers";

jest.mock("lucide-react-native", () => ({ Library: () => null }));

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
      const colorFor = (tab: string) =>
        StyleSheet.flatten(
          screen
            .UNSAFE_getAllByType(Animated.Text)
            .find((node) => node.props.testID === `podcast-tab-${tab}-label`)!
            .props.style,
        ).color;
      const opacityFor = (tab: string) =>
        StyleSheet.flatten(
          screen
            .UNSAFE_getAllByType(Animated.View)
            .find(
              (node) => node.props.testID === `podcast-tab-${tab}-highlight`,
            )!.props.style,
        ).opacity;
      const libraryColor = colorFor("library");
      const searchColor = colorFor("search");
      const activeColor = libraryColor.__getValue();
      const inactiveColor = searchColor.__getValue();
      expect(activeColor).not.toBe(inactiveColor);
      expect(opacityFor("library").__getValue()).toBe(1);
      expect(opacityFor("search").__getValue()).toBe(0);
      // Sample the native animation graph halfway, then on the destination page.
      // The controlled React prop deliberately remains "library" throughout.
      act(() => scrollX.setValue((rtl ? 3.5 : 0.5) * 360));
      expect(opacityFor("search").__getValue()).toBe(0.5);
      expect(libraryColor.__getValue()).toBe(searchColor.__getValue());
      act(() => scrollX.setValue((rtl ? 3 : 1) * 360));
      expect(searchColor.__getValue()).toBe(activeColor);
      expect(libraryColor.__getValue()).toBe(inactiveColor);
      expect(opacityFor("search").__getValue()).toBe(1);
      expect(opacityFor("library").__getValue()).toBe(0);
      expect(onTabChange).not.toHaveBeenCalled();
      expect(screen.getByTestId("podcast-tab-pager")).toHaveProp(
        "decelerationRate",
        "fast",
      );
    } finally {
      I18nManager.isRTL = original;
    }
  },
);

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
  expect(commands.at(-1)).toMatchObject({ id: "podcast-tab-strip", x: 200 });
  fireEvent(strip, "layout", { nativeEvent: { layout: { width: 200 } } });
  expect(commands.at(-1)).toMatchObject({ id: "podcast-tab-strip", x: 250 });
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
