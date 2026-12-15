import React from "react";
import { act, fireEvent, screen } from "@testing-library/react-native";
import { renderWithProviders as render } from "../../test/renderWithProviders";

import { ErrorState, LoadingState } from "./PodcastCurrentListModal.stories";
import { SaveEpisode } from "./PodcastPlayerMoreActionsModal.stories";

jest.mock("lucide-react-native", () => ({
  Headphones: "Headphones",
  ListMusic: "ListMusic",
  RefreshCw: "RefreshCw",
  X: "X",
  Download: "Download",
  ListPlus: "ListPlus",
  MoreHorizontal: "MoreHorizontal",
}));
jest.mock("../../components/CachedCoverImage", () => ({
  CachedCoverImage: require("expo-image").Image,
}));
jest.mock("../../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://api.test",
}));
// Only replace the native sheet transport; the production contents and controls
// still own dismissal, loading and retry behavior.
jest.mock("../../components/ui/NativeBottomSheet", () => ({
  NativeBottomSheet: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

const closeList = () =>
  fireEvent.press(
    screen.getByRole("button", { name: "Close current podcast list" }),
  );

it("holds a list error, retries locally, and replays it after close and reopen", async () => {
  render(ErrorState.render());
  const errorMessage = "Couldn't load the current podcast list.";
  await screen.findByText(errorMessage);
  closeList();
  expect(screen.queryByText(errorMessage)).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Reopen current list" }));
  await screen.findByText(errorMessage);
  fireEvent.press(
    screen.getByRole("button", { name: "Reload current podcast list" }),
  );
  expect(
    await screen.findByText("Current episode: Reduced vowels in fast speech"),
  ).toBeOnTheScreen();
  expect(screen.queryByText(errorMessage)).toBeNull();
});

it("keeps loading stable and supplies rows only after the explicit local action", async () => {
  jest.useFakeTimers();
  try {
    render(LoadingState.render());
    await act(async () => jest.advanceTimersByTime(120_000));
    expect(screen.getByRole("progressbar")).toBeOnTheScreen();
    closeList();
    expect(screen.queryByRole("progressbar")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Open loaded list" }));
    expect(
      await screen.findByText("Current episode: Reduced vowels in fast speech"),
    ).toBeOnTheScreen();
    closeList();
    fireEvent.press(
      screen.getByRole("button", { name: "Reopen current list" }),
    );
    expect(screen.getByRole("progressbar")).toBeOnTheScreen();
  } finally {
    jest.useRealTimers();
  }
});

it("closes more actions through the real control and resets the selected action on replay", () => {
  render(SaveEpisode.render());
  fireEvent.press(screen.getByRole("button", { name: "Download episode" }));
  expect(
    screen.getByText("Preview selected: Download episode"),
  ).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Download episode" })).toBeNull();
  fireEvent.press(screen.getByRole("button", { name: "Reopen more actions" }));
  expect(
    screen.getByRole("button", { name: "Download episode" }),
  ).toBeOnTheScreen();
  expect(screen.queryByText("Preview selected: Download episode")).toBeNull();
});
