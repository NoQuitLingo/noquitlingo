import React from "react";
import { AppState } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import {
  useFrameCallback,
  useReducedMotion,
  withTiming,
} from "react-native-reanimated";
import type { PodcastFeed } from "@lumoralingo/api";

import { CachedCoverImage } from "../../components/CachedCoverImage";
import { PodcastArtworkImage } from "./PodcastArtworkImage";
import { LibraryFeedCard, PodcastDiscoveryCard } from "./PodcastCards";
import { PodcastHomeContinueRail } from "./PodcastHomeSurfaces";
import { PodcastPlaylistCoverStack } from "./PodcastPlaylistCoverStack";

// Candidate selection is this component's contract; scoped cache behavior is
// exercised with its real shared view model in CachedCoverImage.test.tsx.
jest.mock("../../components/CachedCoverImage", () => ({
  CachedCoverImage: jest.fn((props) =>
    require("react").createElement(require("expo-image").Image, props),
  ),
}));

jest.mock("lucide-react-native", () => ({
  Headphones: () => null,
  Clock: () => null,
  MoreHorizontal: () => null,
  Trash2: () => null,
}));
jest.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => value?.trim() || undefined,
}));
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  useSharedValue: (value: number) => require("react").useRef({ value }).current,
  useFrameCallback: jest.fn(
    () =>
      require("react").useRef({
        setActive: jest.fn(),
        isActive: false,
        callbackId: 1,
      }).current,
  ),
  useReducedMotion: jest.fn(() => false),
  withTiming: jest.fn((value) => value),
}));

const originalAppState = AppState.currentState;

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(useReducedMotion).mockReturnValue(false);
  AppState.currentState = "active";
});

afterEach(() => {
  AppState.currentState = originalAppState;
});

const getRenderedImageUri = () =>
  (screen.getByTestId("podcast-artwork-image").props.source as { uri: string })
    .uri;

describe("PodcastArtworkImage", () => {
  it("reports the candidate that actually painted, not a pending or failed source", () => {
    const displayed = jest.fn();
    render(
      <PodcastArtworkImage
        uris={["large", "thumb"]}
        onSourceDisplay={displayed}
      />,
    );
    expect(displayed).not.toHaveBeenCalled();
    const oldDisplay = screen.getByTestId("podcast-artwork-image").props
      .onDisplay;
    fireEvent(screen.getByTestId("podcast-artwork-image"), "error");
    act(() => oldDisplay());
    expect(displayed).not.toHaveBeenCalled();
    fireEvent(screen.getByTestId("podcast-artwork-image"), "display");
    expect(displayed).toHaveBeenCalledWith("thumb");
  });

  it("falls back from large player artwork to the existing thumbnail", () => {
    render(
      <PodcastArtworkImage
        uris={[
          "https://api.test/episode/42/artwork?variant=large",
          "https://api.test/episode/42/artwork?variant=thumb",
        ]}
      />,
    );
    expect(getRenderedImageUri()).toContain("variant=large");
    expect(
      screen.queryByTestId("podcast-artwork-placeholder", {
        includeHiddenElements: true,
      }),
    ).toBeNull();

    fireEvent(screen.getByTestId("podcast-artwork-image"), "error");
    expect(getRenderedImageUri()).toContain("variant=thumb");
  });

  it("keeps a loaded fallback when resume metadata adds another artwork candidate", () => {
    const large = "https://api.test/episode/42/artwork?variant=large";
    const thumbnail = "https://api.test/episode/42/artwork?variant=thumb";
    const view = render(<PodcastArtworkImage uris={[large, thumbnail]} />);
    fireEvent(screen.getByTestId("podcast-artwork-image"), "error");
    fireEvent(screen.getByTestId("podcast-artwork-image"), "load");
    expect(getRenderedImageUri()).toBe(thumbnail);

    view.rerender(
      <PodcastArtworkImage
        uris={[large, thumbnail, "https://provider.test/feed.jpg"]}
      />,
    );
    expect(getRenderedImageUri()).toBe(thumbnail);
  });

  it("ignores a late image failure from the previous episode", () => {
    const view = render(
      <PodcastArtworkImage uris={["old-large", "old-thumb"]} />,
    );
    const oldOnError = screen.getByTestId("podcast-artwork-image").props
      .onError;
    view.rerender(<PodcastArtworkImage uris={["new-large", "new-thumb"]} />);
    fireEvent(screen.getByTestId("podcast-artwork-image"), "error");
    expect(getRenderedImageUri()).toBe("new-thumb");

    act(() => oldOnError());
    expect(getRenderedImageUri()).toBe("new-thumb");
  });

  it("retries artwork URIs when the candidate list changes", () => {
    const view = render(<PodcastArtworkImage uris={["download-cover"]} />);
    expect(getRenderedImageUri()).toBe("download-cover");

    fireEvent(screen.getByTestId("podcast-artwork-image"), "error");
    expect(screen.queryByTestId("podcast-artwork-image")).toBeNull();
    expect(screen.getByTestId("podcast-artwork-fallback")).toBeTruthy();

    view.rerender(
      <PodcastArtworkImage uris={["current-cover", "download-cover"]} />,
    );
    expect(getRenderedImageUri()).toBe("current-cover");

    view.rerender(<PodcastArtworkImage uris={["download-cover"]} />);
    expect(getRenderedImageUri()).toBe("download-cover");
  });
});

const placeholder = () =>
  screen.getByTestId("podcast-artwork-placeholder", {
    includeHiddenElements: true,
  });

// The bitmap reveal is immediate even while the pending indicator animates.
const expectStaticReveal = () => {
  expect(withTiming).not.toHaveBeenCalled();
  expect(
    screen.queryByTestId("podcast-artwork-placeholder", {
      includeHiddenElements: true,
    }),
  ).toBeNull();
};

describe("Podcast cover reveals", () => {
  it("animates the four-point placeholder until native artwork display", () => {
    render(<PodcastArtworkImage uri="cover" revealOnDisplay />);
    expect(
      screen.getAllByTestId("book-cover-point", {
        includeHiddenElements: true,
      }),
    ).toHaveLength(4);
    const { setActive } = jest.mocked(useFrameCallback).mock.results[0].value;
    expect(setActive).toHaveBeenLastCalledWith(true);

    fireEvent(screen.getByTestId("podcast-artwork-image"), "display");
    expectStaticReveal();
    expect(setActive).toHaveBeenLastCalledWith(false);
  });

  it("keeps unchanged Library artwork out of action-only updates while dispatching the latest actions", () => {
    const item: PodcastFeed = {
      id: 7,
      title: "Learning English",
      author: "Host",
      image_url: "https://example.com/cover.jpg",
      rss_url: "https://example.com/feed.xml",
      episode_count: 12,
    };
    const firstOpen = jest.fn(),
      nextOpen = jest.fn();
    const firstRemove = jest.fn(),
      nextRemove = jest.fn();
    const view = render(
      <LibraryFeedCard
        item={item}
        width={160}
        onPress={firstOpen}
        onUnsubscribePress={firstRemove}
      />,
    );
    const artworkRenders = jest.mocked(CachedCoverImage).mock.calls.length;
    expect(artworkRenders).toBeGreaterThan(0);
    view.rerender(
      <LibraryFeedCard
        item={item}
        width={160}
        onPress={nextOpen}
        onUnsubscribePress={nextRemove}
      />,
    );
    expect(jest.mocked(CachedCoverImage).mock.calls).toHaveLength(
      artworkRenders,
    );
    fireEvent.press(screen.getByText("Learning English"));
    fireEvent.press(
      screen.getByTestId("podcast-library-cover-action-trigger-7"),
    );
    fireEvent.press(
      screen.getByTestId("podcast-library-cover-action-unsubscribe-7"),
    );
    expect(nextOpen).toHaveBeenCalledTimes(1);
    expect(nextRemove).toHaveBeenCalledTimes(1);
    expect(firstOpen).not.toHaveBeenCalled();
    expect(firstRemove).not.toHaveBeenCalled();
  });

  it.each(["library", "search"] as const)(
    "lets native display reveal %s covers above the pending skeleton",
    (tab) => {
      const feed: PodcastFeed = {
        id: 7,
        title: "Learning English",
        author: "Host",
        image_url: "https://example.com/cover.jpg",
        rss_url: "https://example.com/feed.xml",
        episode_count: 12,
      };
      const card = (item: PodcastFeed) =>
        tab === "library" ? (
          <LibraryFeedCard item={item} onPress={jest.fn()} width={160} />
        ) : (
          <PodcastDiscoveryCard item={item} onPress={jest.fn()} width={160} />
        );
      const view = render(card(feed));
      const image = screen.getByTestId("podcast-artwork-image");
      expect(screen.getByText("Learning English")).toBeVisible();
      expect(screen.getByText("Host")).toBeVisible();
      expect(placeholder()).toHaveStyle({
        position: "absolute",
        top: 0,
        bottom: 0,
        left: 0,
        right: 0,
        opacity: 1,
      });
      expect(placeholder().props.pointerEvents).toBe("none");
      expect(image.props.transition).toBe(0);
      expect(
        screen.getAllByTestId(/^podcast-artwork-(placeholder|image)$/, {
          includeHiddenElements: true,
        }),
      ).toEqual([placeholder(), image]);
      expect(withTiming).not.toHaveBeenCalled();

      fireEvent(image, "display");
      expectStaticReveal();
      expect(screen.getByTestId("podcast-artwork-image")).toBe(image);

      view.rerender(card({ ...feed, author: "Updated Host" }));
      expect(screen.getByText("Updated Host")).toBeVisible();
      expectStaticReveal();
    },
  );

  it("disables the native cover fade for reduced motion", () => {
    jest.mocked(useReducedMotion).mockReturnValue(true);
    render(<PodcastArtworkImage uri="cover" revealOnDisplay />);
    expect(screen.getByTestId("podcast-artwork-image").props.transition).toBe(
      0,
    );
  });

  it("uses the same reveal for Continue Listening artwork", () => {
    render(
      <PodcastHomeContinueRail
        items={[
          {
            id: 42,
            title: "Continue episode",
            feedTitle: "Learning English",
            artworkUris: ["continue-cover"],
            progressPercent: 25,
            remainingLabel: "15:00 LEFT",
          },
        ]}
        onPressItem={jest.fn()}
      />,
    );
    expect(screen.getByText("Continue episode")).toBeVisible();
    expect(withTiming).not.toHaveBeenCalled();
    fireEvent(screen.getByTestId("podcast-artwork-image"), "display");
    expectStaticReveal();
  });

  it.each([false, true])(
    "reveals playlist covers without animating compact icons (compact: %s)",
    (compact) => {
      render(
        <PodcastPlaylistCoverStack
          coverImageUrls={["playlist-cover"]}
          compact={compact}
        />,
      );
      const image = screen.getByTestId("playlist-cover-playlist-cover", {
        includeHiddenElements: true,
      });
      if (compact) {
        expect(
          screen.queryByTestId("podcast-artwork-placeholder", {
            includeHiddenElements: true,
          }),
        ).toBeNull();
        expect(withTiming).not.toHaveBeenCalled();
      } else {
        expect(placeholder()).toHaveStyle({ opacity: 1 });
        fireEvent(image, "display");
        expectStaticReveal();
      }
    },
  );

  it("keeps the placeholder while an alternate artwork candidate is pending", () => {
    render(<PodcastArtworkImage uris={["large", "thumb"]} revealOnDisplay />);
    const image = screen.getByTestId("podcast-artwork-image");
    const { onError, onSettled, onDisplay } = image.props;
    act(() => {
      onError({ error: "unavailable" });
      onSettled();
    });
    expect(getRenderedImageUri()).toBe("thumb");
    expect(placeholder()).toHaveStyle({ opacity: 1 });
    expect(withTiming).not.toHaveBeenCalled();

    act(() => onDisplay());
    expect(withTiming).not.toHaveBeenCalled();
    fireEvent(screen.getByTestId("podcast-artwork-image"), "display");
    expectStaticReveal();
  });

  it.each(["missing", "unavailable"])(
    "reveals a local fallback for %s artwork",
    (state) => {
      render(
        <PodcastArtworkImage
          uris={state === "missing" ? [] : ["managed-cover", "provider-cover"]}
          revealOnDisplay
        />,
      );
      if (state === "unavailable") {
        fireEvent(screen.getByTestId("podcast-artwork-image"), "settled");
        // Managed terminal delivery reveals the local fallback, not a raw
        // provider request that bypasses the scoped cover owner.
        expect(getRenderedImageUri()).toBe("managed-cover");
      }
      expect(screen.getByTestId("podcast-artwork-fallback")).toBeTruthy();
      expectStaticReveal();
    },
  );

  it("resets a recycled cover and ignores its previous image's late display", () => {
    const view = render(<PodcastArtworkImage uri="old" revealOnDisplay />);
    const oldDisplay = screen.getByTestId("podcast-artwork-image").props
      .onDisplay;
    fireEvent(screen.getByTestId("podcast-artwork-image"), "display");
    expectStaticReveal();
    jest.mocked(withTiming).mockClear();

    view.rerender(<PodcastArtworkImage uri="new" revealOnDisplay />);
    expect(placeholder()).toHaveStyle({ opacity: 1 });
    act(() => oldDisplay());
    expect(withTiming).not.toHaveBeenCalled();
    fireEvent(screen.getByTestId("podcast-artwork-image"), "display");
    expectStaticReveal();
  });
});
