import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { usePodcastStore } from "@noquitlingo/store";
import type { PodcastEpisode } from "@noquitlingo/api";

const mockLoadContent = jest.fn();
const mockPlaybackListeners = new Set<() => void>();
let mockPlayback = {
  activeBookId: "",
  currentTrackId: "",
  currentTrackTitle: "",
};

jest.mock("../services/AudiobookPlaybackService", () => ({
  audiobookPlaybackService: {
    getSnapshot: () => mockPlayback,
    subscribe: (listener: () => void) => {
      mockPlaybackListeners.add(listener);
      return () => mockPlaybackListeners.delete(listener);
    },
  },
}));
jest.mock("./PlayerBarContent", () => {
  mockLoadContent();
  const { useState } = require("react");
  const { Pressable, Text } = require("react-native");
  return {
    __esModule: true,
    default: function PlayerContent() {
      const [count, setCount] = useState(0);
      return (
        <Pressable
          accessibilityRole="button"
          onPress={() => setCount(count + 1)}
        >
          <Text>Player state {count}</Text>
        </Pressable>
      );
    },
  };
});

import PlayerBar from "./PlayerBar";

beforeEach(() => {
  usePodcastStore.getState().reset();
  mockPlayback = {
    activeBookId: "",
    currentTrackId: "",
    currentTrackTitle: "",
  };
});

function publishPlayback(patch: Partial<typeof mockPlayback>) {
  act(() => {
    mockPlayback = { ...mockPlayback, ...patch };
    mockPlaybackListeners.forEach((listener) => listener());
  });
}

it("leaves presentation unloaded until a session arrives and preserves its state across playback gaps", () => {
  const view = render(<PlayerBar />);
  expect(mockLoadContent).not.toHaveBeenCalled();
  expect(screen.queryByRole("button")).toBeNull();

  publishPlayback({ activeBookId: "book", currentTrackId: "track" });
  expect(mockLoadContent).not.toHaveBeenCalled();

  act(() =>
    usePodcastStore.getState().setEpisode({ id: 42 } as PodcastEpisode),
  );
  expect(mockLoadContent).toHaveBeenCalledTimes(1);
  fireEvent.press(screen.getByRole("button"));
  expect(screen.getByText("Player state 1")).toBeTruthy();

  act(() => usePodcastStore.getState().reset());
  view.rerender(<PlayerBar />);
  expect(screen.getByText("Player state 1")).toBeTruthy();
  publishPlayback({ currentTrackTitle: "Chapter 1" });
  expect(screen.getByText("Player state 1")).toBeTruthy();
});

it("opens for an audiobook session without requiring a podcast", () => {
  render(<PlayerBar />);
  expect(screen.queryByRole("button")).toBeNull();
  publishPlayback({
    activeBookId: "book",
    currentTrackId: "track",
    currentTrackTitle: "Chapter 1",
  });
  expect(screen.getByText("Player state 0")).toBeTruthy();
});

it("renders a restored session on the first mount", () => {
  usePodcastStore.getState().setEpisode({ id: 42 } as PodcastEpisode);
  render(<PlayerBar />);
  expect(screen.getByText("Player state 0")).toBeTruthy();
});
