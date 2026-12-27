import React from "react";
import {
  act,
  cleanupAsync,
  render,
  waitFor,
} from "@testing-library/react-native";
import { focusManager, onlineManager } from "@tanstack/react-query";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  podcastFavoritesResource,
  podcastPlaylistsResource,
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import { podcastApi } from "@noquitlingo/api";
import { usePodcastLibraryPrewarm } from "./usePodcastLibraryPrewarm";
import { useMobilePodcastPlaylists } from "./useMobilePodcastPlaylists";
import type { PodcastTopTab } from "./podcastHomeHelpers";
import { createMobileLocalFixture } from "../../test/localDataFixture";
import { podcastPlaylistsLocalResource } from "@noquitlingo/shared/local-data";
import { apiGet } from "@noquitlingo/api";

let mockCache: ClientReadCache;
let storage: ReturnType<typeof createMemoryCacheStorage>;
let mockRouteFocused = true;
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
jest.mock("expo-router", () => ({
  useFocusEffect: (callback: () => void | (() => void)) => {
    require("react").useEffect(
      () => (mockRouteFocused ? callback() : undefined),
      [callback, mockRouteFocused],
    );
  },
}));
jest.mock("@noquitlingo/api", () => ({
  ...jest.requireActual("@noquitlingo/api"),
  apiGet: jest.fn(),
  authFetch: jest.fn(
    async () =>
      new Response("[]", {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
  ),
  podcastApi: {
    getFavorites: jest.fn(async () => []),
    getPlaylists: jest.fn(async () => []),
    getTrending: jest.fn(async () => []),
    getCategories: jest.fn(async () => []),
  },
}));
jest.mock("../../lib/mmkvStorage", () => ({
  mobileStorageAsync: { getItem: async () => "true" },
}));
jest.mock("../../lib/persistenceScope", () => ({
  resolveScopedPersistenceKey: async () => "scoped",
}));

let playlistModel: ReturnType<typeof useMobilePodcastPlaylists>;
let mockPreparePlaylists: (signal: AbortSignal) => Promise<void>;
function PlaylistObserver() {
  playlistModel = useMobilePodcastPlaylists(false);
  return null;
}
function View({
  tab = "library",
  enabled = true,
}: {
  tab?: PodcastTopTab;
  enabled?: boolean;
}) {
  usePodcastLibraryPrewarm(tab, enabled, false, mockPreparePlaylists);
  return null;
}
async function idle() {
  await act(async () => {
    await jest.advanceTimersByTimeAsync(800);
  });
}
beforeEach(() => {
  jest.useFakeTimers();
  jest.clearAllMocks();
  onlineManager.setOnline(true);
  focusManager.setFocused(true);
  mockRouteFocused = true;
  storage = createMemoryCacheStorage();
  mockCache = new ClientReadCache(storage);
  mockCache.setScope("account-a");
  // This retained scheduler has an explicit injected preparation callback.
  mockPreparePlaylists = async (signal) => {
    await mockCache.prefetch(
      podcastPlaylistsResource(() => podcastApi.getPlaylists()),
      { signal },
    );
  };
});
afterEach(async () => {
  await cleanupAsync();
  mockCache.dispose();
  focusManager.setFocused(undefined);
  onlineManager.setOnline(true);
  jest.useRealTimers();
});
it("prewarms unvisited lists serially and waits for actual persistence", async () => {
  let release!: () => void;
  const barrier = new Promise<void>((resolve) => {
    release = resolve;
  });
  const commit = storage.commit;
  jest.spyOn(storage, "commit").mockImplementation(async (...args) => {
    await barrier;
    return commit(...args);
  });
  render(<View />);
  expect(podcastApi.getFavorites).not.toHaveBeenCalled();
  await idle();
  expect(podcastApi.getFavorites).toHaveBeenCalledTimes(1);
  expect(podcastApi.getPlaylists).not.toHaveBeenCalled();
  // Native completion can outlive the UI storage wait. It still owns its slot.
  await act(async () => {
    await jest.advanceTimersByTimeAsync(2100);
  });
  expect(podcastApi.getPlaylists).not.toHaveBeenCalled();
  await act(async () => {
    release();
  });
  await waitFor(() => expect(podcastApi.getTrending).toHaveBeenCalledTimes(1));
  expect((await storage.usage()).entries).toBe(4);
  // An unopened Favorites tab can now restore after process restart offline.
  await cleanupAsync();
  mockCache.dispose();
  mockCache = new ClientReadCache(storage);
  mockCache.setScope("account-a");
  const network = jest.fn(async () => {
    throw new Error("offline");
  });
  const restored = await mockCache.read(
    podcastFavoritesResource(network, {
      locale: "en-US",
      limit: 200,
      offset: 0,
    }),
  );
  expect(restored.source).toBe("disk");
  expect(network).not.toHaveBeenCalled();
});

it("publishes committed playlists after an initial hidden local miss, before selection", async () => {
  mockCache.setScope(createCacheScope("https://api.test", "account-a"));
  const fixture = await createMobileLocalFixture(mockCache);
  jest.mocked(apiGet).mockResolvedValueOnce([
    {
      id: "learning",
      name: "Learning mix",
      created_at: "2026-09-01",
      updated_at: "2026-09-01",
      is_default: false,
      items: [],
    },
  ]);
  mockPreparePlaylists = async (signal) => {
    if (signal.aborted) return;
    fixture.runtime.setAvailable(true);
    await fixture.runtime.synchronize(podcastPlaylistsLocalResource(), true);
    fixture.runtime.setAvailable(false);
  };
  try {
    const view = render(
      <>
        <View tab="favorites" />
        <PlaylistObserver />
      </>,
      { wrapper: fixture.wrapper },
    );
    await act(async () => {});
    expect(playlistModel.loading).toBe(true);
    expect(apiGet).not.toHaveBeenCalled();
    await idle();
    await waitFor(() =>
      expect(playlistModel.playlists.map((item) => item.name)).toEqual([
        "Learning mix",
      ]),
    );
    expect(playlistModel.loading).toBe(false);
    expect(apiGet).toHaveBeenCalledTimes(1);
    view.rerender(
      <>
        <View tab="playlists" />
        <PlaylistObserver />
      </>,
    );
    expect(playlistModel.loading).toBe(false);
    expect(playlistModel.playlists).toHaveLength(1);
    await cleanupAsync();
  } finally {
    fixture.dispose();
  }
});

it.each(["offline", "background", "route", "account"])(
  "stops queued warming on %s",
  async (reason) => {
    let release!: () => void;
    jest.mocked(podcastApi.getFavorites).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = () => resolve([]);
        }),
    );
    const view = render(<View />);
    await idle();
    expect(podcastApi.getFavorites).toHaveBeenCalledTimes(1);
    await act(async () => {
      if (reason === "offline") onlineManager.setOnline(false);
      if (reason === "background") focusManager.setFocused(false);
      if (reason === "account") mockCache.setScope(null);
    });
    if (reason === "route") {
      mockRouteFocused = false;
      await view.rerenderAsync(<View />);
    }
    await act(async () => {
      release();
      await jest.advanceTimersByTimeAsync(1000);
    });
    expect(podcastApi.getPlaylists).not.toHaveBeenCalled();
  },
);

it("leaves a selected tab to the foreground and resumes remaining warming on reconnect", async () => {
  const view = render(<View />);
  await view.rerenderAsync(<View tab="favorites" />);
  await idle();
  expect(podcastApi.getFavorites).not.toHaveBeenCalled();
  expect(podcastApi.getPlaylists).toHaveBeenCalledTimes(1);
  await act(async () => {
    onlineManager.setOnline(false);
  });
  await view.rerenderAsync(<View tab="library" />);
  await idle();
  expect(podcastApi.getFavorites).not.toHaveBeenCalled();
  await act(async () => {
    onlineManager.setOnline(true);
  });
  await idle();
  expect(podcastApi.getFavorites).toHaveBeenCalledTimes(1);
});

it("keeps a denial latched across tab changes and reconnect", async () => {
  jest.mocked(podcastApi.getFavorites).mockRejectedValueOnce({ status: 403 });
  const view = render(<View />);
  await idle();
  expect(podcastApi.getFavorites).toHaveBeenCalledTimes(1);
  await view.rerenderAsync(<View tab="search" />);
  await act(async () => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
  });
  await idle();
  expect(podcastApi.getFavorites).toHaveBeenCalledTimes(1);
  expect(podcastApi.getPlaylists).not.toHaveBeenCalled();
});
