import React from "react";
import { Platform, Text, View } from "react-native";
import { Stack, Tabs, router, useLocalSearchParams } from "expo-router";
import {
  act,
  cleanup,
  renderRouter,
  waitFor,
} from "expo-router/testing-library";
import { usePodcastStore } from "@noquitlingo/store";
import type { PodcastEpisode } from "@noquitlingo/api";

import PodcastLayout from "../../app/podcast/_layout";
import PlayerBar from "../components/PlayerBar";
// Load the real player graph outside the navigation deadline. PlayerBar.startup
// separately checks that production defers this module until playback begins.
import "../components/PlayerBarContent";
import { getNormalPlayerPresentation } from "../features/player/normalPlayerPresentation";
import { mobileRoutes } from "./routes";

// Keep the actual navigator and global player's prefetch effect. Native paint
// and audio transport are outside this navigation-history regression.
jest.mock("../theme/mobileThemeContext", () => ({
  useMobileTheme: () => ({ surfaces: { page: { backgroundColor: "white" } } }),
}));
jest.mock("../components/PlayerBarView", () => ({
  PlayerBarView: () => null,
}));
jest.mock("../features/podcast/CurrentPodcastArtwork", () => ({
  CurrentPodcastArtworkImage: () => null,
  useCurrentPodcastArtworkEdgeSource: () => undefined,
}));
jest.mock("../features/player/PlayerCoverTransition", () => ({
  usePlayerCoverTransition: () => null,
}));
jest.mock("../features/podcast/PodcastCurrentListModal", () => ({
  PodcastCurrentListModal: () => null,
}));
jest.mock("../services/AudioService", () => ({ audioService: {} }));
jest.mock("../services/AudiobookPlaybackService", () => {
  const snapshot = { activeBookId: null };
  return {
    audiobookPlaybackService: {
      getSnapshot: () => snapshot,
      subscribe: () => () => {},
    },
  };
});

function RootLayout() {
  return (
    <View style={{ flex: 1 }}>
      <Stack screenOptions={{ headerShown: false, animation: "none" }}>
        <Stack.Screen name="(tabs)" dangerouslySingular />
        <Stack.Screen
          name="podcast"
          options={{
            presentation: getNormalPlayerPresentation(Platform.OS).presentation,
            contentStyle: { backgroundColor: "transparent" },
          }}
        />
      </Stack>
      <PlayerBar />
    </View>
  );
}

function Player() {
  const { episodeId } = useLocalSearchParams<{ episodeId: string }>();
  return <Text>Episode {episodeId}</Text>;
}

function renderPodcastNavigation() {
  return renderRouter(
    {
      _layout: RootLayout,
      "(tabs)/_layout": () => <Tabs screenOptions={{ headerShown: false }} />,
      "(tabs)/nav": () => <Text>Home</Text>,
      "(tabs)/podcast": () => <Text>Podcast hub</Text>,
      "podcast/_layout": PodcastLayout,
      "podcast/[id]": () => <Text>Podcast feed</Text>,
      "podcast/player": Player,
    },
    { initialUrl: "/podcast" },
  );
}

const episode = (id: number) =>
  ({
    id,
    title: `Episode ${id}`,
    audio_url: `https://example.com/${id}.mp3`,
    duration_seconds: 600,
  }) as PodcastEpisode;

let idleSequence = 0;
const pendingIdle = new Map<
  number,
  Parameters<typeof requestIdleCallback>[0]
>();
function flushPrefetch() {
  act(() => {
    const callbacks = [...pendingIdle.values()];
    pendingIdle.clear();
    callbacks.forEach((callback) =>
      callback({ didTimeout: false, timeRemaining: () => 50 }),
    );
  });
}

const originalRequestIdleCallback = global.requestIdleCallback;
const originalCancelIdleCallback = global.cancelIdleCallback;
beforeEach(() => {
  global.requestIdleCallback = (callback) => {
    const id = ++idleSequence;
    pendingIdle.set(id, callback);
    return id;
  };
  global.cancelIdleCallback = (id) => {
    pendingIdle.delete(id);
  };
  usePodcastStore.getState().reset();
  usePodcastStore.getState().setEpisode(episode(42));
});
afterEach(() => {
  cleanup();
  pendingIdle.clear();
  global.requestIdleCallback = originalRequestIdleCallback;
  global.cancelIdleCallback = originalCancelIdleCallback;
});

it.each([7, 8])(
  "returns to the hub after playing consecutive episodes with second feed %i",
  async (secondFeedId) => {
    const app = renderPodcastNavigation();
    flushPrefetch();
    act(() => router.push(mobileRoutes.podcastFeed(7)));
    await waitFor(() => expect(app.getPathname()).toBe("/podcast/7"));
    flushPrefetch();

    act(() => router.push(mobileRoutes.podcastPlayer(42, "/podcast/7")));
    await waitFor(() => expect(app.getSearchParams().episodeId).toBe("42"));
    act(() => router.back());
    await waitFor(() => expect(app.getPathname()).toBe("/podcast/7"));
    flushPrefetch();

    if (secondFeedId !== 7) {
      act(() => router.back());
      await waitFor(() => expect(app.getPathname()).toBe("/podcast"));
      flushPrefetch();
      act(() => router.push(mobileRoutes.podcastFeed(secondFeedId)));
      await waitFor(() =>
        expect(app.getPathname()).toBe(`/podcast/${secondFeedId}`),
      );
      flushPrefetch();
    }

    const secondFeedPath = `/podcast/${secondFeedId}`;
    act(() => {
      usePodcastStore.getState().setEpisode(episode(43));
      router.push(mobileRoutes.podcastPlayer(43, secondFeedPath));
    });
    await waitFor(() => expect(app.getSearchParams().episodeId).toBe("43"));
    act(() => router.back());
    await waitFor(() => expect(app.getPathname()).toBe(secondFeedPath));
    flushPrefetch();
    act(() => router.back());
    await waitFor(() => expect(app.getPathname()).toBe("/podcast"));
  },
);
