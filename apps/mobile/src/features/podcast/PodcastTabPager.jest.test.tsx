import React, { useState } from "react";
import { I18nManager, TextInput } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";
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
function swipeTo(index: number) {
  fireEvent(screen.getByTestId("podcast-tab-viewport"), "layout", {
    nativeEvent: { layout: { width: 360 } },
  });
  const pager = screen.getByTestId("podcast-tab-pager");
  fireEvent(pager, "scrollBeginDrag", {
    nativeEvent: { contentOffset: { x: 0 } },
  });
  fireEvent(pager, "momentumScrollEnd", {
    nativeEvent: { contentOffset: { x: index * 360 } },
  });
}

it("synchronizes swipes and tab presses while preserving visited page state", () => {
  render(<Hub />);
  fireEvent.changeText(screen.getByLabelText("library draft"), "retained");
  swipeTo(1);
  expect(screen.getByRole("tab", { name: "search" })).toBeSelected();
  expect(screen.queryByLabelText("library draft")).toBeNull();
  fireEvent.press(screen.getByRole("tab", { name: "playlists" }));
  expect(screen.getByLabelText("playlists draft")).toBeTruthy();
  fireEvent.press(screen.getByRole("tab", { name: "library" }));
  expect(screen.getByLabelText("library draft")).toHaveProp(
    "value",
    "retained",
  );
});

it("starts on the routed tab and clamps swipes at the ends", () => {
  render(<Hub initial="downloads" />);
  expect(screen.getByRole("tab", { name: "downloads" })).toBeSelected();
  swipeTo(20);
  expect(screen.getByRole("tab", { name: "playlists" })).toBeSelected();
  swipeTo(-2);
  expect(screen.getByRole("tab", { name: "library" })).toBeSelected();
});

it("maps physical swipe pages to logical tabs in RTL", () => {
  const original = I18nManager.isRTL;
  I18nManager.isRTL = true;
  try {
    render(<Hub />);
    swipeTo(3);
    expect(screen.getByRole("tab", { name: "search" })).toBeSelected();
  } finally {
    I18nManager.isRTL = original;
  }
});
