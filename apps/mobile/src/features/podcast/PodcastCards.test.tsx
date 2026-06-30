import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native/pure";
import { describe, expect, it, vi } from "vitest";

import { colorTokens, rgbaToken } from "../../styles/tokens";

vi.mock("react-native", async () => {
  const React = await import("react");

  const createHostComponent = (name: string) => {
    const Component = React.forwardRef<any, any>((props, ref) =>
      React.createElement(name, { ...props, ref }, props.children),
    );
    Component.displayName = name;
    return Component;
  };

  const absoluteFill = {
    position: "absolute",
    left: 0,
    right: 0,
    top: 0,
    bottom: 0,
  };

  return {
    Image: createHostComponent("ReactNativeImage"),
    StyleSheet: {
      absoluteFill,
      absoluteFillObject: absoluteFill,
      create: (styles: unknown) => styles,
      flatten: (style: unknown) => style,
    },
    Text: createHostComponent("Text"),
    TouchableOpacity: createHostComponent("TouchableOpacity"),
    View: createHostComponent("View"),
  };
});

vi.mock("expo-image", async () => {
  const React = await import("react");
  return {
    Image: (props: Record<string, unknown>) =>
      React.createElement("ExpoImage", props),
  };
});

vi.mock("lucide-react-native", async () => {
  const React = await import("react");
  return {
    Headphones: (props: Record<string, unknown>) =>
      React.createElement("Headphones", props),
    MoreHorizontal: (props: Record<string, unknown>) =>
      React.createElement("MoreHorizontal", props),
    Trash2: (props: Record<string, unknown>) =>
      React.createElement("Trash2", props),
  };
});

vi.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => value?.trim() || undefined,
}));

import { LibraryFeedCard, PodcastDiscoveryCard } from "./PodcastCards";

describe("PodcastDiscoveryCard artwork", () => {
  it("uses local fallback UI instead of a remote placeholder when artwork is missing", () => {
    render(
      <PodcastDiscoveryCard
        item={{ title: "No Art", author: "Example" } as any}
        onPress={vi.fn()}
        width={160}
      />,
    );

    expect(screen.getByTestId("podcast-artwork-fallback")).toBeTruthy();
    expect(screen.queryByTestId("podcast-artwork-image")).toBeNull();
  });

  it("tries the original artwork url before local fallback when thumbnail loading fails", () => {
    render(
      <PodcastDiscoveryCard
        item={{
          title: "Backend Thumb",
          author: "Example",
          artwork: {
            thumbnail_url: "/api/podcast/feed/7/artwork?variant=thumb",
            image_url: "https://cdn.example.com/feed-original.jpg",
          },
        } as any}
        onPress={vi.fn()}
        width={160}
      />,
    );

    const image = screen.getByTestId("podcast-artwork-image");
    expect(image.props.source).toEqual({
      uri: "/api/podcast/feed/7/artwork?variant=thumb",
    });

    fireEvent(image, "error");

    const fallbackImage = screen.getByTestId("podcast-artwork-image");
    expect(fallbackImage.props.source).toEqual({
      uri: "https://cdn.example.com/feed-original.jpg",
    });

    fireEvent(fallbackImage, "error");

    expect(screen.getByTestId("podcast-artwork-fallback")).toBeTruthy();
    expect(screen.queryByTestId("podcast-artwork-image")).toBeNull();
  });

  it("renders artwork through a sized native wrapper with an absolute fill image", () => {
    render(
      <PodcastDiscoveryCard
        item={{
          title: "Backend Thumb",
          author: "Example",
          artwork: {
            thumbnail_url: "/api/podcast/feed/7/artwork?variant=thumb",
          },
        } as any}
        onPress={vi.fn()}
        width={160}
      />,
    );

    expect(screen.getByTestId("podcast-artwork-frame")).toBeTruthy();
    expect(screen.getByTestId("podcast-artwork-image").props.style).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ position: "absolute", left: 0, right: 0 }),
      ]),
    );
  });
});

describe("LibraryFeedCard cover actions", () => {
  it("uses the shared translucent overlay style for podcast library options", () => {
    render(
      <LibraryFeedCard
        item={{ id: 7, title: "Library Podcast", author: "Host" } as any}
        onPress={vi.fn()}
        onUnsubscribePress={vi.fn()}
        width={160}
      />,
    );

    const optionsButton = screen.getByLabelText(
      "Podcast options for Library Podcast",
    );

    expect(optionsButton.props.style).toMatchObject({
      backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.66),
      borderColor: rgbaToken(colorTokens.surface.cardRgb, 0.32),
      borderRadius: 999,
      borderWidth: 1,
    });
    expect(
      optionsButton.findByProps({ color: colorTokens.text.inverse, size: 16 }),
    ).toBeTruthy();

    fireEvent.press(optionsButton, { stopPropagation: vi.fn() });

    const closeButton = screen.getByLabelText(
      "Close podcast options for Library Podcast",
    );
    expect(
      screen.getByTestId("podcast-library-cover-action-menu-7").props.style,
    ).toMatchObject({
      backgroundColor: "transparent",
      borderWidth: 0,
      elevation: 0,
    });
    expect(closeButton.props.style).toMatchObject({
      backgroundColor: rgbaToken(colorTokens.action.primaryBgRgb, 0.66),
      borderColor: rgbaToken(colorTokens.surface.cardRgb, 0.32),
      borderRadius: 999,
      borderWidth: 1,
    });
    expect(
      closeButton.findByProps({ color: colorTokens.text.inverse, size: 16 }),
    ).toBeTruthy();
    expect(
      screen
        .getByLabelText("Unsubscribe from Library Podcast")
        .findByProps({ color: colorTokens.text.inverse, size: 16 }),
    ).toBeTruthy();
  });
});
