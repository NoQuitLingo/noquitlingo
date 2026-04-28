import React from "react";
import { act, create } from "react-test-renderer";
import { afterAll, describe, expect, it, vi } from "vitest";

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
    Modal: createHostComponent("Modal"),
    View: createHostComponent("View"),
    Text: createHostComponent("Text"),
    TextInput: createHostComponent("TextInput"),
    TouchableOpacity: createHostComponent("TouchableOpacity"),
    KeyboardAvoidingView: createHostComponent("KeyboardAvoidingView"),
    Platform: { OS: "ios" },
  };
});

vi.mock("lucide-react-native", () => ({
  Check: (props: unknown) => React.createElement("Check", props),
  ListMusic: (props: unknown) => React.createElement("ListMusic", props),
  Plus: (props: unknown) => React.createElement("Plus", props),
  X: (props: unknown) => React.createElement("X", props),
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

import { PodcastPlaylistModal } from "./PodcastPlaylistModal";

const renderTree = (element: React.ReactElement) => {
  let tree!: ReturnType<typeof create>;
  act(() => {
    tree = create(element);
  });
  return tree;
};

describe("PodcastPlaylistModal", () => {
  it("guides first-time users to create a playlist and add the episode", () => {
    const onCreatePlaylist = vi.fn();
    const tree = renderTree(
      <PodcastPlaylistModal
        visible={true}
        playlists={[]}
        onClose={vi.fn()}
        onCreatePlaylist={onCreatePlaylist}
        onSelectPlaylist={vi.fn()}
      />,
    );

    expect(
      tree.root.find(
        (instance) => instance.props.testID === "playlist-empty-state",
      ),
    ).toBeTruthy();

    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "playlist-name-input")
        .props.onChangeText("Commute Practice");
    });
    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "playlist-create-button")
        .props.onPress();
    });

    expect(onCreatePlaylist).toHaveBeenCalledWith("Commute Practice");
  });

  it("marks playlists that already contain the episode as added", () => {
    const onSelectPlaylist = vi.fn();
    const tree = renderTree(
      <PodcastPlaylistModal
        visible={true}
        episodeId={42}
        playlists={[
          {
            id: "test",
            name: "test",
            createdAt: "2026-04-28T00:00:00.000Z",
            updatedAt: "2026-04-28T00:00:00.000Z",
            items: [{ episodeId: 42, addedAt: "2026-04-28T00:00:00.000Z" }],
          },
        ]}
        onClose={vi.fn()}
        onCreatePlaylist={vi.fn()}
        onSelectPlaylist={onSelectPlaylist}
      />
    );

    expect(
      tree.root.findAll((instance) => instance.children.includes("Added")),
    ).toHaveLength(1);

    act(() => {
      tree.root
        .find((instance) => instance.props.testID === "playlist-option-test")
        .props.onPress();
    });

    expect(onSelectPlaylist).not.toHaveBeenCalled();
  });
});
