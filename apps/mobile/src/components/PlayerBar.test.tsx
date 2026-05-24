import React from "react";
import { ActivityIndicator } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
} from "@testing-library/react-native/pure";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { usePodcastStore } from "@lumoralingo/store";

vi.stubGlobal("React", React);

const routerMock = vi.hoisted(() => ({
  push: vi.fn(),
}));

const audioServiceMock = vi.hoisted(() => ({
  pause: vi.fn(),
  resume: vi.fn(),
  unload: vi.fn(),
}));

vi.mock("expo-router", () => ({
  usePathname: () => "/podcast/1",
  useRouter: () => routerMock,
}));

vi.mock("lucide-react-native", () => ({
  Music: (props: unknown) => React.createElement("Music", props),
  Pause: (props: unknown) => React.createElement("Pause", props),
  Play: (props: unknown) => React.createElement("Play", props),
  X: (props: unknown) => React.createElement("X", props),
}));

vi.mock("../services/AudioService", () => ({
  audioService: audioServiceMock,
}));

import PlayerBar from "./PlayerBar";

describe("PlayerBar podcast loading state", () => {
  beforeEach(() => {
    act(() => {
      const store = usePodcastStore.getState();
      store.reset();
      store.setBuffering(false);
      store.setEpisode({
        id: 42,
        title: "Episode under test",
        audio_url: "https://example.com/audio.mp3",
        duration_seconds: 600,
      } as any);
      store.setIsPlaying(false);
      store.setBuffering(true);
    });
    routerMock.push.mockClear();
    audioServiceMock.pause.mockClear();
    audioServiceMock.resume.mockClear();
    audioServiceMock.unload.mockClear();
  });

  it("shows loading instead of paused while the current episode is buffering", () => {
    const view = render(<PlayerBar />);

    expect(screen.getByText(/Loading/)).toBeTruthy();
    expect(
      screen.getByLabelText("Pause podcast").props.accessibilityState,
    ).toMatchObject({
      busy: true,
    });
    expect(view.UNSAFE_getByType(ActivityIndicator)).toBeTruthy();
  });

  it("pauses instead of resuming when tapped while buffering", () => {
    render(<PlayerBar />);

    fireEvent.press(screen.getByLabelText("Pause podcast"));

    expect(audioServiceMock.pause).toHaveBeenCalledTimes(1);
    expect(audioServiceMock.resume).not.toHaveBeenCalled();
  });

  it("keeps the collapsed bar loading until playback timing is ready", () => {
    act(() => {
      const store = usePodcastStore.getState();
      store.setBuffering(false);
      store.setIsPlaying(false);
      store.setProgress(0, 1);
    });

    const view = render(<PlayerBar />);

    expect(screen.getByText(/Loading/)).toBeTruthy();
    expect(
      screen.getByLabelText("Resume podcast").props.accessibilityState,
    ).toMatchObject({
      busy: true,
    });
    expect(view.UNSAFE_getByType(ActivityIndicator)).toBeTruthy();
  });

  it("closes without triggering playback or opening the player", () => {
    render(<PlayerBar />);

    fireEvent.press(screen.getByLabelText("Close podcast mini player"));

    expect(audioServiceMock.unload).toHaveBeenCalledTimes(1);
    expect(audioServiceMock.pause).not.toHaveBeenCalled();
    expect(audioServiceMock.resume).not.toHaveBeenCalled();
    expect(routerMock.push).not.toHaveBeenCalled();
    expect(usePodcastStore.getState().currentEpisode).toBeNull();
  });
});
