import { afterEach, describe, expect, it, vi } from "vitest";
import { apiGet, apiPost, authService, podcastApi } from "@noquitlingo/api";
import { createCacheScope } from "../../clientCache/identity";
import { ClientReadCache } from "../../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../../clientCache/memoryStorage";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { bindLocalDataRuntime, LocalDataRuntime } from "../runtime";
import { projectedRecord, newestFirst } from "../records";
import type { SavedPodcastEpisode } from "./podcast";
import type { LocalResource } from "../contracts";
import {
  podcastFavoriteIdsLocalResource,
  podcastFavoritesLocalResource,
  podcastPlaylistsLocalResource,
  registerPodcastLists,
  subscribePodcastLists,
  synchronizePlaylists,
} from "./podcastLists";

vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  apiGet: vi.fn(),
  apiPost: vi.fn(),
}));
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose());
  vi.restoreAllMocks();
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
});
async function owner(now: () => number = Date.now) {
  const { storage, close } = await createLocalSqliteFixture();
  cleanup.push(close);
  const runtime = new LocalDataRuntime(async () => storage, now);
  runtime.setAvailable(false);
  cleanup.push(() => runtime.dispose());
  runtime.setScope(createCacheScope("https://backend.test", "a"));
  await runtime.context();
  vi.spyOn(authService, "captureLocalAdmissionGuard").mockReturnValue(
    () => true,
  );
  cleanup.push(registerPodcastLists(runtime));
  return { runtime, storage };
}

async function observedOwner() {
  const { storage, close } = await createLocalSqliteFixture();
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://backend.test", "a"));
  const runtime = bindLocalDataRuntime(cache, async () => storage);
  vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
  runtime.setAvailable(false);
  await runtime.context();
  const changed = vi.fn(),
    retired = vi.fn();
  const unsubscribe = subscribePodcastLists(changed, retired);
  cleanup.push(
    close,
    () => cache.dispose(),
    () => runtime.dispose(),
    unsubscribe,
  );
  return { runtime, storage, changed, retired };
}

const unrelatedResource: LocalResource<number> = {
  id: "statistics:notification-control",
  feature: "statistics",
  collections: ["resource-snapshots"],
  read: async () => ({ data: 1, complete: true }),
  synchronize: async () => undefined,
};

describe("Podcast list admission notifications", () => {
  it("does not retire or reload lists for deferred, running or completed synchronization", async () => {
    const { runtime, changed, retired } = await observedOwner();
    await runtime.synchronize(unrelatedResource);
    runtime.setAvailable(true);
    await runtime.synchronize(unrelatedResource, true);
    expect(changed).not.toHaveBeenCalled();
    expect(retired).not.toHaveBeenCalled();
    expect(runtime.getAdmission()).not.toBeNull();
    expect(apiGet).not.toHaveBeenCalled();
  });

  it("observes list records and empty-list checkpoints, not unrelated publications", async () => {
    const { runtime, changed, retired } = await observedOwner();
    const context = await runtime.context();
    await context.commit({
      origin: "remote",
      upserts: [projectedRecord("notes", "unrelated", { text: "fixture" })],
      checkpoint: {
        id: "statistics:pending:UTC",
        recipe: 1,
        cursor: null,
        coverage: "partial",
        snapshot: "report",
        synchronizedAt: 1,
      },
    });
    expect(changed).not.toHaveBeenCalled();
    await context.commit({
      origin: "remote",
      upserts: [
        projectedRecord(
          "podcast-memberships",
          "favorite:7",
          {
            episodeId: 7,
            favorite: true,
            favoritedAt: "2026-01-01T00:00:00Z",
          },
          { parent: "favorites" },
        ),
      ],
    });
    expect(changed).toHaveBeenCalledTimes(1);
    for (const id of ["podcast:favorite-membership", "podcast:playlists"])
      await context.commit({
        origin: "remote",
        checkpoint: {
          id,
          recipe: 1,
          cursor: null,
          coverage: "complete",
          snapshot: null,
          synchronizedAt: 2,
        },
      });
    expect(changed).toHaveBeenCalledTimes(3);
    expect(retired).not.toHaveBeenCalled();
  });

  it("withdraws on real account changes and reactivates without extra sync-state retirement", async () => {
    const { runtime, changed, retired } = await observedOwner();
    runtime.setScope(createCacheScope("https://backend.test", "b"));
    expect(retired).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
    await runtime.context();
    expect(changed).toHaveBeenCalledTimes(1);
    runtime.setScope(createCacheScope("https://backend.test", "a"));
    await runtime.context();
    expect(retired).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledTimes(2);
    await runtime.synchronize(unrelatedResource);
    expect(retired).toHaveBeenCalledTimes(2);
    expect(changed).toHaveBeenCalledTimes(2);
  });

  it("withdraws a restricted owner once and ignores subsequent deferred-state notices", async () => {
    const { runtime, changed, retired } = await observedOwner();
    await runtime.restrict(runtime.getAdmission()!.scope);
    expect(retired).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
    await runtime.synchronize(unrelatedResource);
    expect(retired).toHaveBeenCalledTimes(1);
    expect(changed).not.toHaveBeenCalled();
  });
});

describe("Podcast list business ownership", () => {
  it("shows a saved preview episode in Favorites before syncing or subscribing", async () => {
    const { runtime } = await owner();
    const context = await runtime.context();
    await podcastApi.addFavoriteEpisode(42, {
      episode: {
        id: 42,
        title: "Discovery episode",
        guid: "preview-episode",
        audio_url: "https://example.test/ep.mp3",
      },
      feed: { id: 7, title: "Unfollowed show" },
    });

    expect(
      (await podcastFavoriteIdsLocalResource().read(context)).data,
    ).toEqual([42]);
    const items = (await podcastFavoritesLocalResource().read(context)).data;
    expect(items).toEqual([
      expect.objectContaining({
        episode: expect.objectContaining({
          id: 42,
          title: "Discovery episode",
        }),
        feed: expect.objectContaining({ id: 7, title: "Unfollowed show" }),
      }),
    ]);
    expect(apiGet).not.toHaveBeenCalled();
    expect(apiPost).not.toHaveBeenCalled();
  });

  it("reads only the requested favorite window without draining complete membership history", async () => {
    const { runtime } = await owner(),
      context = await runtime.context();
    const date = "2026-10-04T00:00:00Z";
    const membership = Array.from({ length: 1000 }, (_, index) => {
      const episodeId = index + 1;
      return projectedRecord(
        "podcast-memberships",
        `favorite:${episodeId}`,
        {
          episodeId,
          favorite: true,
          favoritedAt: date,
        },
        { parent: "favorites", order: newestFirst(date, episodeId) },
      );
    });
    for (let offset = 0; offset < membership.length; offset += 200)
      await context.commit({
        origin: "remote",
        upserts: membership.slice(offset, offset + 200),
      });
    const episodes = Array.from({ length: 300 }, (_, index) => {
      const id = 1000 - index;
      const episode: SavedPodcastEpisode = {
        id,
        guid: `episode-${id}`,
        title: `Episode ${id}`,
        audio_url: "",
        feed_id: 1,
        transcript_available: false,
      };
      return projectedRecord("podcast-episodes", String(id), episode);
    });
    for (let offset = 0; offset < episodes.length; offset += 200)
      await context.commit({
        origin: "remote",
        upserts: episodes.slice(offset, offset + 200),
      });
    await context.commit({
      origin: "remote",
      upserts: [
        projectedRecord("podcast-feeds", "1", {
          id: 1,
          title: "Feed",
          rss_url: "",
        }),
      ],
      checkpoint: {
        id: "podcast:favorite-membership",
        recipe: 1,
        cursor: null,
        snapshot: null,
        coverage: "complete",
        synchronizedAt: 1,
      },
    });
    const query = vi.fn(context.query);
    const first = await podcastFavoritesLocalResource(200).read({
      ...context,
      query,
    });
    expect(first.complete).toBe(true);
    expect(first.data?.map((item) => item.episode.id)).toEqual(
      Array.from({ length: 200 }, (_, index) => 1000 - index),
    );
    const membershipQueries = () =>
      query.mock.calls.filter(
        ([options]) => options.collection === "podcast-memberships",
      );
    expect(membershipQueries()).toHaveLength(1);
    query.mockClear();
    const page = await podcastFavoritesLocalResource(30, 190).read({
      ...context,
      query,
    });
    expect(page.data?.map((item) => item.episode.id)).toEqual(
      Array.from({ length: 30 }, (_, index) => 810 - index),
    );
    expect(membershipQueries().map(([options]) => options.limit)).toEqual([
      200, 20,
    ]);
    await podcastApi.removeFavoriteEpisode(990);
    const removed = await podcastFavoritesLocalResource(200).read(context);
    expect(removed.data).toHaveLength(200);
    expect(removed.data?.some((item) => item.episode.id === 990)).toBe(false);
    expect(removed.data?.at(-1)?.episode.id).toBe(800);
    expect(
      (await podcastFavoriteIdsLocalResource().read(context)).data,
    ).toHaveLength(999);
    expect(
      (await podcastFavoritesLocalResource(30, 2000).read(context)).data,
    ).toEqual([]);
    expect(apiGet).not.toHaveBeenCalled();
  });

  it("preserves unknown, locally removed and admitted-empty favorites", async () => {
    const { runtime } = await owner(),
      context = await runtime.context();
    const resource = podcastFavoritesLocalResource(20);
    expect(await resource.read(context)).toEqual({ complete: false });
    await podcastApi.removeFavoriteEpisode(7);
    expect(await resource.read(context)).toEqual({ data: [], complete: false });
    await context.commit({
      origin: "remote",
      checkpoint: {
        id: "podcast:favorite-membership",
        recipe: 1,
        cursor: null,
        snapshot: null,
        coverage: "complete",
        synchronizedAt: 1,
      },
    });
    expect(await resource.read(context)).toEqual({ data: [], complete: true });
  });
  it("keeps offline creation, reordering and intentional removal through failed refresh", async () => {
    const { runtime } = await owner();
    const playlist = await podcastApi.createPlaylist("My list");
    await podcastApi.addEpisodeToPlaylist(playlist.id, 1);
    await podcastApi.addEpisodeToPlaylist(playlist.id, 2);
    await podcastApi.moveEpisodeInPlaylist(playlist.id, 2, "up");
    await podcastApi.removeEpisodeFromPlaylist(playlist.id, 1);
    const context = await runtime.context();
    vi.mocked(apiGet).mockRejectedValue(new TypeError("offline"));
    await expect(synchronizePlaylists(context)).rejects.toThrow();
    const restored = await podcastPlaylistsLocalResource().read(context);
    expect(restored.data?.[0].items.map((item) => item.episode_id)).toEqual([
      2,
    ]);
    // Even a complete stale server snapshot cannot erase pending local intent.
    vi.mocked(apiGet).mockResolvedValue([]);
    await synchronizePlaylists(context);
    expect(
      (await podcastPlaylistsLocalResource().read(context)).data?.[0].id,
    ).toBe(playlist.id);
    await podcastApi.deletePlaylist(playlist.id);
    expect((await podcastPlaylistsLocalResource().read(context)).data).toEqual(
      [],
    );
  });

  it("an older favorite ACK preserves a newer removal and retries the exact failed ID", async () => {
    let now = 0;
    const { runtime, storage } = await owner(() => now);
    await podcastApi.addFavoriteEpisode(7);
    const admission = runtime.getAdmission()!;
    const first = (await storage.operations(admission.scope, 20))[0];
    let release: ((value: unknown) => void) | undefined;
    vi.mocked(apiPost).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    );
    runtime.setAvailable(true);
    const flushing = runtime.flush();
    // Wait for the request itself, never for a guessed elapsed delay.
    await vi.waitFor(() => expect(release).toBeDefined());
    await podcastApi.removeFavoriteEpisode(7);
    // Committing a removal during the first flush schedules its own replay.
    vi.mocked(apiPost).mockRejectedValueOnce(new TypeError("response lost"));
    release!({
      operation_id: first.id,
      favorite: true,
      episode_id: 7,
      deleted: false,
      playlist: null,
    });
    await flushing;
    const context = await runtime.context();
    expect(
      (await podcastFavoriteIdsLocalResource().read(context)).data,
    ).toEqual([]);
    const removal = (await storage.operations(admission.scope, 20))[0];
    await runtime.flush();
    expect(apiPost).toHaveBeenCalledTimes(2);
    expect(vi.mocked(apiPost).mock.calls[1][1]).toMatchObject({
      operation_id: removal.id,
      favorite: false,
    });
    expect((await storage.operations(admission.scope, 20))[0].id).toBe(
      removal.id,
    );
    vi.mocked(apiPost).mockResolvedValueOnce({
      operation_id: removal.id,
      favorite: false,
      episode_id: 7,
      deleted: false,
      playlist: null,
    });
    await runtime.flush();
    expect((await storage.operations(admission.scope, 20))[0].id).toBe(
      removal.id,
    );
    now = 3000; // Recovery observes the same pending command after cooldown.
    await runtime.flush();
    expect(await storage.operations(admission.scope, 20)).toEqual([]);
    expect(
      (await podcastFavoriteIdsLocalResource().read(context)).data,
    ).toEqual([]);
  });

  it("does not expose a prior account's created list after reactivation", async () => {
    const { runtime } = await owner();
    await podcastApi.createPlaylist("Account A");
    runtime.setScope(createCacheScope("https://backend.test", "b"));
    const context = await runtime.context();
    expect(
      (await podcastPlaylistsLocalResource().read(context)).data,
    ).toBeUndefined();
  });
});
