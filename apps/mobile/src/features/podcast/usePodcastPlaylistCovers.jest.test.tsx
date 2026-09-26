import React from "react";
import { Text } from "react-native";
import {
  act,
  cleanupAsync,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { onlineManager } from "@tanstack/react-query";
import { podcastApi } from "@lumoralingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { usePodcastPlaylistCovers } from "./usePodcastPlaylistCovers";

let mockCache: ClientReadCache;
let storage: ReturnType<typeof createMemoryCacheStorage>;
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
jest.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (url: string) => url,
}));
jest.mock("@lumoralingo/api", () => ({
  authService: { captureRuntimeGuard: () => () => true },
  podcastApi: { getEpisodesBatch: jest.fn() },
}));
const cover = "/api/podcast/feed/7/artwork?variant=thumb";
const playlists = [
  {
    id: "learning",
    name: "Learning",
    createdAt: "2026-09-01",
    updatedAt: "2026-09-01",
    items: [{ episodeId: 42, addedAt: "2026-09-01" }],
  },
];
function View({ mode }: { mode: "online" | "cache-only" | "disabled" }) {
  const covers = usePodcastPlaylistCovers(playlists, mode);
  return <Text>{covers.learning?.join(",") || "pending"}</Text>;
}
beforeEach(() => {
  onlineManager.setOnline(true);
  storage = createMemoryCacheStorage();
  mockCache = new ClientReadCache(storage);
  mockCache.setScope("account-a");
  jest
    .mocked(podcastApi.getEpisodesBatch)
    .mockReset()
    .mockResolvedValue([
      {
        episode: { id: 42, title: "Saved episode" },
        feed: { id: 7, title: "Saved feed", artwork: { thumbnail_url: cover } },
      },
    ] as never);
});
afterEach(async () => {
  await cleanupAsync();
  mockCache.dispose();
  onlineManager.setOnline(true);
  jest.useRealTimers();
});
it.each([false, true])(
  "restores hidden cover URLs before selection without network (offline=%s)",
  async (offline) => {
    render(<View mode="online" />);
    await screen.findByText(cover);
    await waitFor(async () => expect((await storage.usage()).entries).toBe(1));
    await cleanupAsync();
    mockCache.dispose();
    mockCache = new ClientReadCache(storage, {
      now: () => Date.now() + 6 * 60_000,
    });
    mockCache.setScope("account-a");
    onlineManager.setOnline(!offline);
    jest.mocked(podcastApi.getEpisodesBatch).mockClear();
    const view = render(<View mode="cache-only" />);
    await screen.findByText(cover);
    expect(podcastApi.getEpisodesBatch).not.toHaveBeenCalled();
    view.rerender(<View mode="online" />);
    expect(screen.getByText(cover)).toBeTruthy();
    await act(async () => {});
    expect(podcastApi.getEpisodesBatch).toHaveBeenCalledTimes(offline ? 0 : 1);
  },
);
it.each([false, true])(
  "retries a busy hidden disk once offline, unless retired (retire=%s)",
  async (retire) => {
    render(<View mode="online" />);
    await screen.findByText(cover);
    await waitFor(async () => expect((await storage.usage()).entries).toBe(1));
    await cleanupAsync();
    mockCache.dispose();
    mockCache = new ClientReadCache(storage);
    mockCache.setScope("account-a");
    onlineManager.setOnline(false);
    jest.mocked(podcastApi.getEpisodesBatch).mockClear();
    jest.useFakeTimers();
    const read = jest
      .spyOn(storage, "read")
      .mockImplementationOnce(() => new Promise(() => {}));
    const view = render(<View mode="cache-only" />);
    await act(async () => {
      await jest.advanceTimersByTimeAsync(2100);
    });
    expect(screen.queryByText(cover)).toBeNull();
    if (retire) await view.unmountAsync();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
    expect(read).toHaveBeenCalledTimes(retire ? 1 : 2);
    if (!retire) expect(screen.getByText(cover)).toBeTruthy();
    expect(podcastApi.getEpisodesBatch).not.toHaveBeenCalled();
  },
);

it("does not turn a hidden miss into an episode request, but retries on selection", async () => {
  const view = render(<View mode="cache-only" />);
  await act(async () => {});
  expect(podcastApi.getEpisodesBatch).not.toHaveBeenCalled();
  view.rerender(<View mode="online" />);
  await screen.findByText(cover);
});
it("does not duplicate supplied metadata reads while disabled and fences account changes", async () => {
  const read = jest.spyOn(mockCache, "read");
  const view = render(<View mode="disabled" />);
  await act(async () => {});
  expect(read).not.toHaveBeenCalled();
  view.rerender(<View mode="online" />);
  await screen.findByText(cover);
  onlineManager.setOnline(false);
  act(() => mockCache.setScope("account-b"));
  expect(screen.queryByText(cover)).toBeNull();
  await act(async () => {});
});
