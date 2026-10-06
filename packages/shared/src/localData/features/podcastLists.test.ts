import { afterEach, describe, expect, it, vi } from "vitest";
import { apiGet, apiPost, authService, podcastApi } from "@lumoralingo/api";
import { createCacheScope } from "../../clientCache/identity";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { LocalDataRuntime } from "../runtime";
import {
  podcastFavoriteIdsLocalResource,
  podcastPlaylistsLocalResource,
  registerPodcastLists,
  synchronizePlaylists,
} from "./podcastLists";

vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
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
async function owner() {
  const { storage, close } = await createLocalSqliteFixture();
  cleanup.push(close);
  const runtime = new LocalDataRuntime(async () => storage);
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

describe("Podcast list business ownership", () => {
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
    const { runtime, storage } = await owner();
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
    vi.mocked(apiPost).mockRejectedValueOnce(new TypeError("response lost"));
    await runtime.flush();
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
