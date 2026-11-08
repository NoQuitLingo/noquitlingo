import React, { useContext, useEffect, useLayoutEffect, useState } from "react";
import { Platform, Text, View } from "react-native";
import { act, cleanup, render, screen } from "@testing-library/react-native";
import { FocusedScreenContent } from "./FocusedScreenContent";
import { ScreenContentActivityContext } from "./ScreenContentActivityContext";

let mockFocused = true;
let mockPath: string | null = null;
jest.mock("expo-router", () => ({
  useIsFocused: () => mockFocused,
  usePathname: () => mockPath ?? (mockFocused ? "/" : "/settings"),
}));

const originalPlatform = Platform.OS;
function platform(os: "ios" | "android") {
  Object.defineProperty(Platform, "OS", { configurable: true, value: os });
}

beforeEach(() => {
  mockFocused = true;
  mockPath = null;
  platform("android");
  jest.useFakeTimers();
});
afterEach(() => {
  cleanup();
  Object.defineProperty(Platform, "OS", {
    configurable: true,
    value: originalPlatform,
  });
  jest.useRealTimers();
});

it("pauses hidden updates, then resumes the latest value without remounting", async () => {
  let update!: React.Dispatch<React.SetStateAction<number>>;
  const renders: number[] = [];
  const mounted = jest.fn();
  function Content() {
    const [value, setValue] = useState(0);
    update = setValue;
    renders.push(value);
    useEffect(() => {
      mounted();
    }, []);
    return <Text>{`value:${value}`}</Text>;
  }
  const tree = () => (
    <FocusedScreenContent>
      <Content />
    </FocusedScreenContent>
  );
  const view = render(tree());
  await act(async () => {
    jest.runOnlyPendingTimers();
  });

  mockFocused = false;
  view.rerender(tree());
  await act(async () => {
    jest.runOnlyPendingTimers();
  });
  const beforeUpdates = renders.length;
  await act(async () => {
    update(1);
    update(2);
    update(3);
  });
  expect(renders).toHaveLength(beforeUpdates);

  mockFocused = true;
  view.rerender(tree());
  expect(screen.getByText("value:3")).toBeTruthy();
  expect(mounted).toHaveBeenCalledTimes(1);
});

it.each([
  ["Android player", "android", "/", "/podcast/player/1"],
  ["iOS Home", "ios", "/", "/settings/home"],
  ["iOS Settings", "ios", "/settings/home", "/settings/learning"],
] as const)(
  "keeps %s return resources active until the return page changes",
  async (_name, os, origin, destination) => {
    platform(os);
    mockFocused = false;
    mockPath = destination;
    const activity: boolean[] = [];
    function Content() {
      const active = useContext(ScreenContentActivityContext);
      useEffect(() => {
        activity.push(active);
      }, [active]);
      return <Text>{`active:${active}`}</Text>;
    }
    const tree = () => (
      <FocusedScreenContent>
        <Content />
      </FocusedScreenContent>
    );
    const view = render(tree());
    expect(activity).toEqual([]);
    mockFocused = true;
    mockPath = origin;
    view.rerender(tree());
    await act(async () => {
      jest.runOnlyPendingTimers();
    });
    mockFocused = false;
    view.rerender(tree());
    await act(async () => {
      jest.runOnlyPendingTimers();
    });
    mockPath = destination;
    view.rerender(tree());
    expect(screen.getByText("active:true")).toBeTruthy();
    expect(activity).toEqual([true]);
    mockPath = "/library";
    view.rerender(tree());
    // Image owners still retire synchronously when this is no longer the return page.
    expect(activity).toEqual([true, false]);
  },
);

it("keeps the iOS return page painted before an interactive back gesture starts", async () => {
  platform("ios");
  mockPath = "/settings/home";
  const mounted = jest.fn();
  const hidden = jest.fn();
  function Content() {
    const active = useContext(ScreenContentActivityContext);
    useLayoutEffect(() => {
      mounted();
      return hidden;
    }, []);
    return <Text>{`active:${active}`}</Text>;
  }
  const tree = () => (
    <FocusedScreenContent>
      <Content />
    </FocusedScreenContent>
  );
  const view = render(tree());
  await act(async () => {
    jest.runOnlyPendingTimers();
  });

  mockFocused = false;
  mockPath = "/reading/book";
  view.rerender(tree());
  await act(async () => {
    jest.runOnlyPendingTimers();
  });
  // UIKit can reveal this destination before React Navigation gives it focus.
  expect(screen.getByText("active:false")).toBeTruthy();
  expect(hidden).not.toHaveBeenCalled();

  // A cancelled swipe leaves it unfocused; a completed Back reuses its view.
  mockFocused = true;
  mockPath = "/settings/home";
  view.rerender(tree());
  expect(screen.getByText("active:true")).toBeTruthy();
  expect(mounted).toHaveBeenCalledTimes(1);
});

it.each(["android", "ios"] as const)(
  "withdraws the previous account on %s while hidden and does not mount the next one until focused",
  async (os) => {
    platform(os);
    const unmounted = jest.fn();
    const mounted = jest.fn();
    function Content({ account }: { account: string }) {
      useEffect(() => {
        mounted(account);
        return () => {
          unmounted(account);
        };
      }, [account]);
      return <Text>{account}</Text>;
    }
    // The real Home and Settings owners subscribe to admission above this key.
    const tree = (epoch: number, account: string) => (
      <View>
        <FocusedScreenContent key={epoch}>
          <Content account={account} />
        </FocusedScreenContent>
      </View>
    );
    const view = render(tree(1, "Account A"));
    await act(async () => {
      jest.runOnlyPendingTimers();
    });
    mockFocused = false;
    view.rerender(tree(1, "Account A"));
    await act(async () => {
      jest.runOnlyPendingTimers();
    });

    view.rerender(tree(2, "Account B"));
    expect(unmounted).toHaveBeenCalledWith("Account A");
    expect(
      screen.queryByText("Account A", { includeHiddenElements: true }),
    ).toBeNull();
    expect(mounted).not.toHaveBeenCalledWith("Account B");

    mockFocused = true;
    view.rerender(tree(2, "Account B"));
    expect(screen.getByText("Account B")).toBeTruthy();
    expect(mounted).toHaveBeenCalledWith("Account B");
  },
);
