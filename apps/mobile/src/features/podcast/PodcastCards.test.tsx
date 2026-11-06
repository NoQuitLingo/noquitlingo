import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native/pure";
import { describe, expect, it, vi } from "vitest";

import { colorTokensByTheme, rgbaToken } from "../../styles/tokens";

vi.mock("react-native", async () => {
  const React = await import("react");
  const { createReactNativeMock } =
    await import("../../test/reactNativeTestingMocks");
  const native = createReactNativeMock(React);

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
    ...native,
    ActivityIndicator: createHostComponent("ActivityIndicator"),
    AppState: {
      ...native.AppState,
      addEventListener: () => ({ remove: vi.fn() }),
    },
    Image: createHostComponent("ReactNativeImage"),
    Modal: createHostComponent("Modal"),
    Pressable: createHostComponent("Pressable"),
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
    Check: (props: Record<string, unknown>) =>
      React.createElement("Check", props),
    Headphones: (props: Record<string, unknown>) =>
      React.createElement("Headphones", props),
    MoreHorizontal: (props: Record<string, unknown>) =>
      React.createElement("MoreHorizontal", props),
    Plus: (props: Record<string, unknown>) =>
      React.createElement("Plus", props),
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
        item={
          {
            title: "Backend Thumb",
            author: "Example",
            artwork: {
              thumbnail_url:
                "/api/podcast/discovery/artwork?token=scoped-token",
              image_url: "https://cdn.example.com/feed-original.jpg",
            },
          } as any
        }
        onPress={vi.fn()}
        width={160}
      />,
    );

    const image = screen.getByTestId("podcast-artwork-image");
    expect(image.props.source).toEqual({
      uri: "/api/podcast/discovery/artwork?token=scoped-token",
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
        item={
          {
            title: "Backend Thumb",
            author: "Example",
            artwork: {
              thumbnail_url: "/api/podcast/feed/7/artwork?variant=thumb",
            },
          } as any
        }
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

describe("PodcastDiscoveryCard subscription action", () => {
  it("subscribes from the card without opening the podcast preview", () => {
    const item = {
      title: "Direct Subscribe",
      author: "Example",
      rss_url: "https://example.com/feed.xml",
      is_subscribed: false,
    } as any;
    const onPress = vi.fn();
    const onSubscribePress = vi.fn();
    const stopPropagation = vi.fn();

    render(
      <PodcastDiscoveryCard
        item={item}
        onPress={onPress}
        onSubscribePress={onSubscribePress}
        width={160}
      />,
    );

    const subscribeAction = screen.getByLabelText(
      "Subscribe to Direct Subscribe",
    );

    expect(subscribeAction.props.className).toContain("absolute right-2 top-2");
    expect(subscribeAction.props.style).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          backgroundColor: rgbaToken(
            colorTokensByTheme.light.action.primaryBgRgb,
            0.66,
          ),
          borderRadius: 999,
          height: 34,
          width: 34,
        }),
      ]),
    );

    fireEvent.press(subscribeAction, {
      stopPropagation,
    });

    expect(stopPropagation).toHaveBeenCalledTimes(1);
    expect(onSubscribePress).toHaveBeenCalledWith(item);
    expect(onPress).not.toHaveBeenCalled();
  });

  it("shows the current subscription state instead of another subscribe button", () => {
    render(
      <PodcastDiscoveryCard
        item={
          {
            title: "Already Added",
            rss_url: "https://example.com/added.xml",
            is_subscribed: false,
          } as any
        }
        isSubscribed
        onPress={vi.fn()}
        onSubscribePress={vi.fn()}
        width={160}
      />,
    );

    expect(
      screen.getByLabelText("Subscribed to Already Added").props.className,
    ).toContain("absolute right-2 top-2");
    expect(screen.queryByLabelText("Subscribe to Already Added")).toBeNull();
  });
});

describe("LibraryFeedCard cover actions", () => {
  it("expands inline cover icons before requesting unsubscribe", () => {
    const onUnsubscribePress = vi.fn();
    const onPress = vi.fn();
    render(
      <LibraryFeedCard
        item={{ id: 7, title: "Library Podcast", author: "Host" } as any}
        onPress={onPress}
        onUnsubscribePress={onUnsubscribePress}
        width={160}
      />,
    );

    const optionsButton = screen.getByLabelText(
      "Podcast options for Library Podcast",
    );
    const trigger = screen.getByTestId(
      "podcast-library-cover-action-trigger-7",
    );

    expect(trigger.props.style).toMatchObject({
      backgroundColor: rgbaToken(
        colorTokensByTheme.light.action.primaryBgRgb,
        0.66,
      ),
      borderColor: rgbaToken(colorTokensByTheme.light.surface.cardRgb, 0.32),
      borderRadius: 999,
      borderWidth: 1,
    });
    expect(
      trigger.findByProps({
        color: colorTokensByTheme.light.text.inverse,
        size: 16,
      }),
    ).toBeTruthy();

    fireEvent.press(optionsButton);
    expect(onPress).not.toHaveBeenCalled();
    expect(
      screen.getByTestId("podcast-library-cover-action-menu-7"),
    ).toBeTruthy();
    expect(
      screen.getByTestId("podcast-library-cover-action-unsubscribe-7"),
    ).toBeTruthy();

    fireEvent.press(screen.getByTestId("podcast-library-cover-action-close-7"));
    expect(
      screen.queryByTestId("podcast-library-cover-action-menu-7"),
    ).toBeNull();

    fireEvent.press(
      screen.getByLabelText("Podcast options for Library Podcast"),
    );
    fireEvent.press(screen.getByLabelText("Unsubscribe from Library Podcast"));
    expect(onUnsubscribePress).toHaveBeenCalledTimes(1);
    expect(onPress).not.toHaveBeenCalled();
    expect(
      screen.queryByTestId("podcast-library-cover-action-menu-7"),
    ).toBeNull();
  });
});
// Card fallback ordering is independent of the scoped image owner's own tests.
vi.mock("../../components/CachedCoverImage", async () => ({
  CachedCoverImage: (await import("expo-image")).Image,
}));
