import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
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

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  return {
    ActivityIndicator: createHostComponent("ActivityIndicator"),
    Image: createHostComponent("Image"),
    Pressable: createHostComponent("Pressable"),
    Text: createHostComponent("Text"),
    TouchableOpacity: createHostComponent("TouchableOpacity"),
    View: createHostComponent("View"),
  };
});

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

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const originalConsoleError = console.error;
const consoleErrorSpy = vi
  .spyOn(console, "error")
  .mockImplementation((...args: Parameters<typeof console.error>) => {
    if (
      typeof args[0] === "string" &&
      args[0].includes("react-test-renderer is deprecated")
    ) {
      return;
    }
    originalConsoleError(...args);
  });

afterAll(() => {
  consoleErrorSpy.mockRestore();
});

import PlayerBar from "./PlayerBar";

const renderTree = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(element);
  });
  return tree;
};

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
    const tree = renderTree(<PlayerBar />);

    expect(
      tree.root.findAll(
        (instance) =>
          instance.type === "Text" &&
          instance.children.some(
            (child) => typeof child === "string" && child.includes("Loading"),
          ),
      ).length,
    ).toBeGreaterThan(0);
    expect(tree.root.findAllByType("ActivityIndicator").length).toBeGreaterThan(
      0,
    );
  });

  it("pauses instead of resuming when tapped while buffering", () => {
    const tree = renderTree(<PlayerBar />);
    const playbackButton = tree.root.findByProps({
      accessibilityLabel: "Pause podcast",
    });

    act(() => {
      playbackButton.props.onPress();
    });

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

    const tree = renderTree(<PlayerBar />);

    expect(
      tree.root.findAll(
        (instance) =>
          instance.type === "Text" &&
          instance.children.some(
            (child) => typeof child === "string" && child.includes("Loading"),
          ),
      ).length,
    ).toBeGreaterThan(0);
    expect(tree.root.findAllByType("ActivityIndicator").length).toBeGreaterThan(
      0,
    );
  });

  it("closes without triggering playback or opening the player", () => {
    const tree = renderTree(<PlayerBar />);

    const closeButton = tree.root.findByProps({
      accessibilityLabel: "Close podcast mini player",
    });

    act(() => {
      closeButton.props.onPress();
    });

    expect(audioServiceMock.unload).toHaveBeenCalledTimes(1);
    expect(audioServiceMock.pause).not.toHaveBeenCalled();
    expect(audioServiceMock.resume).not.toHaveBeenCalled();
    expect(routerMock.push).not.toHaveBeenCalled();
    expect(usePodcastStore.getState().currentEpisode).toBeNull();
  });
});
