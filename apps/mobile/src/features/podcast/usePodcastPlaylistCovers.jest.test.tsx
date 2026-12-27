import React from "react";
import { Text } from "react-native";
import {
  act,
  cleanupAsync,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { apiPost } from "@noquitlingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import { ingestPodcastRecords } from "@noquitlingo/shared/local-data";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../test/localDataFixture";
import { usePodcastPlaylistCovers } from "./usePodcastPlaylistCovers";
let mockCache: ClientReadCache;
let fixture: MobileLocalFixture;
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
jest.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (url: string) => url,
}));
jest.mock("@noquitlingo/api", () => ({
  ...jest.requireActual("@noquitlingo/api"),
  authService: { captureRuntimeGuard: () => () => true },
  apiPost: jest.fn(),
}));
const cover = "/api/podcast/feed/7/artwork?variant=thumb";
const records = [
  {
    episode: { id: 42, title: "Saved episode", guid: "42" },
    feed: { id: 7, title: "Saved feed", artwork: { thumbnail_url: cover } },
  },
];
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
async function seed() {
  await ingestPodcastRecords(await fixture.runtime.context(), records as never);
}
async function restart() {
  await cleanupAsync();
  mockCache.dispose();
  mockCache = new ClientReadCache(createMemoryCacheStorage());
  mockCache.setScope(createCacheScope("https://api.test", "account-a"));
  await fixture.reopen(mockCache);
}
beforeEach(async () => {
  mockCache = new ClientReadCache(createMemoryCacheStorage());
  mockCache.setScope(createCacheScope("https://api.test", "account-a"));
  fixture = await createMobileLocalFixture(mockCache);
  jest
    .mocked(apiPost)
    .mockReset()
    .mockResolvedValue(records as never);
});
afterEach(async () => {
  await cleanupAsync();
  fixture.dispose();
  mockCache.dispose();
  jest.useRealTimers();
});
it.each([false, true])(
  "restores hidden cover URLs before selection without network (offline=%s)",
  async (offline) => {
    await seed();
    render(<View mode="cache-only" />);
    await screen.findByText(cover);
    await restart();
    jest.mocked(apiPost).mockClear();
    const view = render(<View mode="cache-only" />);
    await screen.findByText(cover);
    expect(apiPost).not.toHaveBeenCalled();
    fixture.runtime.setAvailable(!offline);
    view.rerender(<View mode="online" />);
    expect(screen.getByText(cover)).toBeTruthy();
    await act(async () => {});
    expect(apiPost).toHaveBeenCalledTimes(offline ? 0 : 1);
  },
);
it.each([false, true])(
  "retries an unavailable hidden local read once offline, unless retired (retire=%s)",
  async (retire) => {
    jest.useFakeTimers();
    const query = jest.spyOn(fixture.storage, "query");
    const view = render(<View mode="cache-only" />);
    await act(async () => {});
    expect(screen.queryByText(cover)).toBeNull();
    const initialReads = query.mock.calls.length;
    expect(initialReads).toBeGreaterThan(0);
    if (retire) await view.unmountAsync();
    await seed();
    query.mockClear();
    await act(async () => {
      await jest.advanceTimersByTimeAsync(1000);
    });
    if (retire) expect(query).not.toHaveBeenCalled();
    else {
      expect(query).toHaveBeenCalled();
      expect(screen.getByText(cover)).toBeTruthy();
      const reads = query.mock.calls.length;
      await act(async () => {
        await jest.advanceTimersByTimeAsync(3000);
      });
      expect(query).toHaveBeenCalledTimes(reads);
    }
    expect(apiPost).not.toHaveBeenCalled();
  },
);
it("does not turn a hidden miss into an episode request, but acquires on selection", async () => {
  const view = render(<View mode="cache-only" />);
  await act(async () => {});
  expect(apiPost).not.toHaveBeenCalled();
  fixture.runtime.setAvailable(true);
  view.rerender(<View mode="online" />);
  await screen.findByText(cover);
  expect(apiPost).toHaveBeenCalledWith(
    "/api/podcast/episodes/batch",
    { episode_ids: [42] },
    expect.objectContaining({ signal: expect.anything() }),
  );
});
it("does not duplicate supplied metadata reads while disabled and fences account changes", async () => {
  const read = jest.spyOn(fixture.storage, "query");
  const view = render(<View mode="disabled" />);
  await act(async () => {});
  expect(read).not.toHaveBeenCalled();
  fixture.runtime.setAvailable(true);
  view.rerender(<View mode="online" />);
  await screen.findByText(cover);
  fixture.runtime.setAvailable(false);
  act(() =>
    mockCache.setScope(createCacheScope("https://api.test", "account-b")),
  );
  expect(screen.queryByText(cover)).toBeNull();
  await act(async () => {});
});
