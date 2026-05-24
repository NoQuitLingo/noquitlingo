import React from "react";
import { ActivityIndicator } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { usePodcastStore } from "@lumoralingo/store";

const mockRouter = {
  push: jest.fn(),
};

jest.mock("expo-router", () => ({
  usePathname: () => "/podcast/1",
  useRouter: () => mockRouter,
}));

jest.mock("lucide-react-native", () => ({
  Music: "Music",
  Pause: "Pause",
  Play: "Play",
  X: "X",
}));

jest.mock("../services/AudioService", () => ({
  audioService: {
    pause: jest.fn(),
    resume: jest.fn(),
    unload: jest.fn(),
  },
}));

import { audioService } from "../services/AudioService";
import PlayerBar from "./PlayerBar";

const mockAudioService = jest.mocked(audioService);

describe("PlayerBar podcast loading state under Jest", () => {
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
    mockRouter.push.mockClear();
    mockAudioService.pause.mockClear();
    mockAudioService.resume.mockClear();
    mockAudioService.unload.mockClear();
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

    expect(mockAudioService.pause).toHaveBeenCalledTimes(1);
    expect(mockAudioService.resume).not.toHaveBeenCalled();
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

    expect(mockAudioService.unload).toHaveBeenCalledTimes(1);
    expect(mockAudioService.pause).not.toHaveBeenCalled();
    expect(mockAudioService.resume).not.toHaveBeenCalled();
    expect(mockRouter.push).not.toHaveBeenCalled();
    expect(usePodcastStore.getState().currentEpisode).toBeNull();
  });
});
