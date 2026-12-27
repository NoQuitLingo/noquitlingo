import React from "react";
import { render } from "@testing-library/react-native/pure";
import { expect, it, vi } from "vitest";
import PodcastClipReviewScreen from "./PodcastClipReviewScreen";
import {
  PodcastEpisodeReviewScreen,
  ReturnFromUnavailableClip,
} from "./PodcastEpisodeReviewScreen";

const route = vi.hoisted(() => ({
  search: {} as Record<string, string>,
  raw: {} as Record<string, string>,
}));
vi.mock("expo-router", () => ({
  useLocalSearchParams: () => route.search,
  useRoute: () => ({ params: route.raw }),
}));
vi.mock("@noquitlingo/store", () => ({ useAuthStore: () => "learner" }));
vi.mock("./PodcastEpisodeReviewScreen", () => ({
  PodcastEpisodeReviewScreen: vi.fn(() => null),
  ReturnFromUnavailableClip: vi.fn(() => null),
}));

it("returns to Podcasts instead of starting a queue without an episode", async () => {
  route.search = { queue: "new" };
  route.raw = {};
  await render(<PodcastClipReviewScreen />);
  expect(vi.mocked(ReturnFromUnavailableClip).mock.calls[0][0]).toEqual({
    returnTo: "/review?category=podcast",
  });
  expect(PodcastEpisodeReviewScreen).not.toHaveBeenCalled();
});

it("opens the requested clip and preserves the original escaped return path", async () => {
  route.search = {
    episode: "7",
    clip: "21",
    returnTo: "/review?category=podcast&initial=#",
  };
  route.raw = { returnTo: "/review?category=podcast&initial=%23" };
  await render(<PodcastClipReviewScreen />);
  expect(
    vi.mocked(PodcastEpisodeReviewScreen).mock.lastCall?.[0],
  ).toMatchObject({
    episodeId: 7,
    initialClipId: 21,
    returnTo: "/review?category=podcast&initial=%23",
  });
});
