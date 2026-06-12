import React from "react";
import { render, screen } from "@testing-library/react-native/pure";
import { describe, expect, it, vi } from "vitest";

import { colorTokens, rgbaToken } from "../../styles/tokens";

const mutationState = vi.hoisted(() => ({
  mutate: vi.fn(),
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
    StyleSheet: {
      create: (styles: any) => styles,
      flatten: (style: any) => style,
    },
    Text: createHostComponent("Text"),
    TextInput: createHostComponent("TextInput"),
    TouchableOpacity: createHostComponent("TouchableOpacity"),
    View: createHostComponent("View"),
  };
});

vi.mock("expo-router", () => ({
  useRouter: () => ({ push: vi.fn() }),
}));

vi.mock("@lumoralingo/api", () => ({
  apiGet: vi.fn(),
  podcastApi: {
    subscribe: vi.fn(),
  },
}));

vi.mock("@tanstack/react-query", () => ({
  useMutation: () => ({
    isPending: false,
    mutate: mutationState.mutate,
    variables: undefined,
  }),
  useQuery: ({ queryKey }: { queryKey: unknown[] }) => {
    if (queryKey.includes("podcast-categories")) {
      return { data: [], isLoading: false };
    }
    return {
      data: [
        {
          artwork_url: "https://example.com/podcast.jpg",
          author: "Host",
          genre: "Education",
          itunes_id: 1,
          rss_url: "https://example.com/feed.xml",
          title: "Test Podcast",
        },
      ],
      isLoading: false,
    };
  },
}));

vi.mock("lucide-react-native", async () => {
  const ReactModule = (await import("react")).default;
  return {
    Check: (props: Record<string, unknown>) =>
      ReactModule.createElement("Check", props),
    Loader2: (props: Record<string, unknown>) =>
      ReactModule.createElement("Loader2", props),
    Plus: (props: Record<string, unknown>) =>
      ReactModule.createElement("Plus", props),
    Search: (props: Record<string, unknown>) =>
      ReactModule.createElement("Search", props),
  };
});

vi.mock("../podcast/PodcastArtworkImage", () => ({
  PodcastArtworkImage: (props: Record<string, unknown>) =>
    React.createElement("PodcastArtworkImage", props),
}));

import PodcastSourceLibraryPanel from "./PodcastSourceLibraryPanel";

describe("PodcastSourceLibraryPanel", () => {
  it("uses the shared cover overlay style for podcast add buttons", () => {
    render(
      <PodcastSourceLibraryPanel
        sourceTitle="Podcast Sources"
        onNotify={vi.fn()}
      />,
    );

    const addButton = screen.getByLabelText("Add Test Podcast");
    const addButtonStyle = Object.assign(
      {},
      ...addButton.props.style.filter(Boolean),
    );

    expect(addButtonStyle).toMatchObject({
      backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.66),
      borderColor: rgbaToken(colorTokens.surface.cardRgb, 0.32),
      borderRadius: 999,
      borderWidth: 1,
      elevation: 0,
      position: "absolute",
      right: 8,
      shadowOpacity: 0,
      top: 8,
    });
    expect(addButton.findByProps({ color: colorTokens.text.inverse })).toBeTruthy();
  });
});
