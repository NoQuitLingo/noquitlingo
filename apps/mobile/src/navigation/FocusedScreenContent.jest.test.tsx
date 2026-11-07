import React, { useContext, useEffect, useState } from "react";
import { Text, View } from "react-native";
import { act, cleanup, render, screen } from "@testing-library/react-native";
import { FocusedScreenContent } from "./FocusedScreenContent";
import { ScreenContentActivityContext } from "./ScreenContentActivityContext";

let mockFocused = true;
let mockPath: string | null = null;
jest.mock("expo-router", () => ({
  useIsFocused: () => mockFocused,
  usePathname: () => mockPath ?? (mockFocused ? "/" : "/settings"),
}));

beforeEach(() => {
  mockFocused = true;
  mockPath = null;
  jest.useFakeTimers();
});
afterEach(() => {
  cleanup();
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

it("keeps the player's visible return page active but retires hidden resources before freezing", async () => {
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
  await act(async () => {
    jest.runOnlyPendingTimers();
  });
  mockFocused = false;
  mockPath = "/";
  view.rerender(tree());
  await act(async () => {
    jest.runOnlyPendingTimers();
  });
  mockPath = "/podcast/player/1";
  view.rerender(tree());
  expect(screen.getByText("active:true")).toBeTruthy();
  expect(activity).toEqual([true]);
  mockPath = "/settings";
  view.rerender(tree());
  // The image cleanup must run before the deferred freeze timer, not only
  // when this retained screen is next focused.
  expect(activity).toEqual([true, false]);
});

it("withdraws the previous account while hidden and does not mount the next one until focused", async () => {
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
});
