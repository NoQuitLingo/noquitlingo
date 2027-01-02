import { expect, test, type Page, type Route } from "@playwright/test";
import { createPcmS16leWavHeader } from "../../../packages/api/src/endpoints/speechSynthesis";
import { seedPodcastOfflineFixture } from "./helpers/podcastOfflineFixture";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillJson,
  installAuthenticatedSession,
  installDeterministicAudio,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";
import {
  fulfillIdleInteractionRoute,
  fulfillActivityReceipt,
  fulfillPlayerCore,
  readCommittedBusinessRows,
} from "./helpers/interactionLocalData";

const podcastFeed = {
  id: 7,
  title: "Critical Feed",
  author: "NoQuitLingo Team",
  description: "A feed used by critical E2E playback coverage.",
  rss_url: "https://example.com/critical.xml",
  website_url: "https://example.com/critical",
  image_url: null,
};

const podcastEpisode = {
  id: 701,
  guid: "critical-episode-701",
  title: "Critical Podcast Episode",
  audio_url: "https://podcast-audio.test/episodes/701.mp3",
  published_at: "2026-06-28T00:00:00.000Z",
  duration_seconds: 180,
  position_seconds: 0,
  progress_percent: 0,
  is_finished: false,
  transcript_status: "completed",
  file_size: 2048,
  image_url: null,
};

async function fulfillEmptyTranscriptionJobsBatch(route: Route) {
  if (
    route.request().method() === "POST" &&
    new URL(route.request().url()).pathname ===
      "/api/podcast/transcription-jobs/batch"
  ) {
    await fulfillJson(route, { jobs: {} });
    return true;
  }
  return false;
}

async function mockPodcastApis(page: Page, { realAudio = false } = {}) {
  const sessionStarts: Array<Record<string, unknown>> = [];

  await installAuthenticatedSession(page);
  if (!realAudio) await installDeterministicAudio(page);
  await installStrictApiMock(page, "critical podcast", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillEmptyTranscriptionJobsBatch(route)) return true;
    // Starting normal playback also prepares the completed transcript.
    if (
      route.request().method() === "GET" &&
      url.pathname === `/api/content/player/podcast/${podcastEpisode.id}` &&
      url.search === "?core=true"
    ) {
      await fulfillPlayerCore(route, {
        id: `podcast:${podcastEpisode.id}`,
        source_type: "podcast",
        title: podcastEpisode.title,
        blocks: [
          {
            type: "audio_segment",
            text: "Welcome to the Critical Feed.",
            start_time: 0,
            end_time: 6,
          },
        ],
        metadata: {
          episode_id: podcastEpisode.id,
          feed_id: podcastFeed.id,
          feed_title: podcastFeed.title,
          duration_seconds: podcastEpisode.duration_seconds,
          transcript_revision: "legacy",
        },
      });
      return true;
    }
    if (
      route.request().method() === "GET" &&
      url.pathname === "/api/content/continue" &&
      url.search === "?limit=20"
    ) {
      await fulfillJson(route, { items: [] });
      return true;
    }

    switch (url.pathname) {
      case "/api/podcast/feeds":
        await fulfillJson(route, [
          {
            id: podcastFeed.id,
            title: podcastFeed.title,
            author: podcastFeed.author,
            episode_count: 1,
            image_url: null,
          },
        ]);
        return true;
      case "/api/podcast/recently-played":
        await fulfillJson(route, []);
        return true;
      case `/api/podcast/feed/${podcastFeed.id}`:
        await fulfillJson(route, {
          feed: podcastFeed,
          episodes: [podcastEpisode],
          total_episodes: 1,
          is_subscribed: true,
        });
        return true;
      case "/api/podcast/favorites/ids":
        await fulfillJson(route, { episode_ids: [] });
        return true;
      case "/api/podcast/episodes/check-size":
        await fulfillJson(route, { updated: {} });
        return true;
      case "/api/podcast/episodes/batch": {
        const body = await readJsonBody<{ episode_ids: number[] }>(route);
        expect(body.episode_ids).toEqual([podcastEpisode.id]);
        // Signed or unavailable addresses still require a current episode.
        await fulfillJson(route, [
          { episode: podcastEpisode, feed: podcastFeed },
        ]);
        return true;
      }
      case `/api/podcast/episode/${podcastEpisode.id}/position`:
        await fulfillJson(route, {
          position_seconds: 0,
          progress_percent: 0,
          is_finished: false,
        });
        return true;
      // V3 starts locally; the playback source context is an actual replayed
      // command, separate from measured listening intervals.
      case "/api/podcast/current-list/context":
        expect(route.request().method()).toBe("POST");
        sessionStarts.push(await readJsonBody(route));
        await fulfillJson(route, { status: "ok" });
        return true;
      case "/api/podcast/session/local-activity":
        await fulfillActivityReceipt(route);
        return true;
      case "/api/podcast/session/ingest-v2":
      case "/api/podcast/session/end-v2":
        await fulfillJson(route, {
          accepted: true,
          applied_delta_seconds: 0,
          server_total_active_seconds: 0,
          last_seq: 1,
        });
        return true;
      case `/api/podcast/episode/${podcastEpisode.id}/position/sync`:
        await fulfillJson(route, { ok: true });
        return true;
      case "/api/podcast/current-list":
        await fulfillJson(route, {
          source_type: "channel",
          source_id: String(podcastFeed.id),
          source_name: podcastFeed.title,
          source_order: null,
          order_mode: "ordered",
          current_episode_id: podcastEpisode.id,
          current_episode: {
            episode: podcastEpisode,
            feed: podcastFeed,
          },
          upcoming: [],
          items: [{ episode: podcastEpisode, feed: podcastFeed }],
          is_complete: false,
        });
        return true;
      case "/api/podcast/current-list/next":
        await fulfillJson(route, null);
        return true;
      default:
        return fulfillIdleInteractionRoute(route, url);
    }
  });

  return { sessionStarts };
}

async function mockPodcastSearchApis(page: Page) {
  const subscriptions: Array<Record<string, unknown>> = [];
  const previews: Array<Record<string, unknown>> = [];
  const searchResult = {
    itunes_id: 99001,
    title: "Searchable Podcast",
    author: "Search Team",
    genre: "Education",
    episode_count: 42,
    rss_url: "https://example.com/searchable.xml",
    is_subscribed: false,
    artwork_url: null,
  };
  const previewFeed = {
    id: 9,
    title: "Searchable Podcast",
    author: "Search Team",
    description: "Previewed from podcast search.",
    rss_url: searchResult.rss_url,
    website_url: "https://example.com/searchable",
    image_url: null,
  };
  const previewEpisode = {
    id: 901,
    guid: "preview-episode-901",
    title: "Previewed Search Episode",
    audio_url: "/api/podcast/episode/901/audio",
    published_at: "2026-06-28T00:00:00.000Z",
    duration_seconds: 120,
    position_seconds: 0,
    progress_percent: 0,
    is_finished: false,
    transcript_status: "none",
    file_size: 1024,
  };

  await installAuthenticatedSession(page);
  await installStrictApiMock(
    page,
    "critical podcast search",
    async (route, url) => {
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      if (await fulfillEmptyTranscriptionJobsBatch(route)) return true;

      switch (url.pathname) {
        case "/api/podcast/categories":
          await fulfillJson(route, [
            { id: "education", name: "Education" },
            { id: "language", name: "Language" },
          ]);
          return true;
        case "/api/podcast/trending":
        case "/api/podcast/recently-played":
          await fulfillJson(route, []);
          return true;
        case "/api/podcast/search":
          expect(url.searchParams.get("q")).toBe("context");
          await fulfillJson(route, [searchResult]);
          return true;
        case "/api/podcast/subscribe":
          subscriptions.push(await readJsonBody(route));
          await fulfillJson(route, { ok: true });
          return true;
        case "/api/podcast/feeds":
          expect(route.request().method()).toBe("GET");
          await fulfillJson(
            route,
            subscriptions.length ? [{ ...previewFeed, episode_count: 1 }] : [],
          );
          return true;
        case "/api/podcast/preview":
          previews.push(await readJsonBody(route));
          await fulfillJson(route, { feed: { id: previewFeed.id } });
          return true;
        case `/api/podcast/feed/${previewFeed.id}`:
          await fulfillJson(route, {
            feed: previewFeed,
            episodes: [previewEpisode],
            total_episodes: 1,
            is_subscribed: true,
          });
          return true;
        case "/api/podcast/favorites/ids":
          await fulfillJson(route, { episode_ids: [] });
          return true;
        case "/api/podcast/episodes/check-size":
          await fulfillJson(route, { updated: {} });
          return true;
        default:
          return false;
      }
    },
  );

  return { previews, subscriptions };
}

async function mockPodcastFavoritesApis(page: Page) {
  const removals: number[] = [];
  let favorites = [
    {
      episode: {
        id: 8101,
        title: "Favorite Context Episode",
        audio_url: "/api/podcast/episode/8101/audio",
        published_at: "2026-06-27T00:00:00.000Z",
        duration_seconds: 600,
        position_seconds: 120,
        progress_percent: 20,
        is_finished: false,
        transcript_status: "completed",
        file_size: 2048,
        image_url: null,
      },
      feed: {
        id: 81,
        title: "Favorite Feed Alpha",
        image_url: null,
      },
      favorited_at: "2026-06-28T09:00:00.000Z",
    },
    {
      episode: {
        id: 8201,
        title: "Saved Listening Episode",
        audio_url: "/api/podcast/episode/8201/audio",
        published_at: "2026-06-25T00:00:00.000Z",
        duration_seconds: 420,
        position_seconds: 0,
        progress_percent: 0,
        is_finished: false,
        transcript_status: "none",
        file_size: 1024,
        image_url: null,
      },
      feed: {
        id: 82,
        title: "Favorite Feed Beta",
        image_url: null,
      },
      favorited_at: "2026-06-28T08:00:00.000Z",
    },
  ];

  await installAuthenticatedSession(page);
  await installDeterministicAudio(page);
  await installStrictApiMock(
    page,
    "critical podcast favorites",
    async (route, url) => {
      if (
        !["/api/podcast/favorites", "/api/podcast/favorites/ids"].includes(
          url.pathname,
        ) &&
        (await fulfillCommonAuthenticatedRoute(route, url))
      )
        return true;
      if (await fulfillEmptyTranscriptionJobsBatch(route)) return true;

      switch (url.pathname) {
        case "/api/podcast/favorites":
          expect(route.request().method()).toBe("GET");
          // Background metadata preparation and the foreground library share
          // actual membership, with their independently bounded page sizes.
          expect(["50", "200"]).toContain(url.searchParams.get("limit"));
          expect(url.searchParams.get("offset")).toBe("0");
          await fulfillJson(route, favorites);
          return true;
        case "/api/podcast/favorites/ids":
          await fulfillJson(route, {
            episode_ids: favorites.map((item) => item.episode.id),
          });
          return true;
        case "/api/podcast/episodes/check-size":
          await fulfillJson(route, { updated: {} });
          return true;
        case "/api/podcast/current-list":
          await fulfillJson(route, null);
          return true;
        case "/api/podcast/local-list-command": {
          expect(route.request().method()).toBe("POST");
          const body = await readJsonBody<{
            kind: string;
            episode_id: number;
            favorite: boolean;
            operation_id: string;
          }>(route);
          expect(body).toMatchObject({ kind: "favorite", favorite: false });
          expect(body.operation_id).toBeTruthy();
          removals.push(body.episode_id!);
          favorites = favorites.filter(
            (item) => item.episode.id !== body.episode_id,
          );
          await fulfillJson(route, {
            operation_id: body.operation_id,
            episode_id: body.episode_id,
            favorite: false,
            playlist: null,
            deleted: false,
          });
          return true;
        }
        default:
          return fulfillIdleInteractionRoute(route, url);
      }
    },
  );

  return { removals };
}

async function mockPodcastDownloadsApis(page: Page) {
  const favoriteAdds: number[] = [];
  const batchRequests: Array<Record<string, unknown>> = [];
  const offlineEpisodeId = 8501;

  await installAuthenticatedSession(page);
  await seedPodcastOfflineFixture(page, offlineEpisodeId, {
    includeInDownloads: true,
  });
  await page.addInitScript(() => {
    Object.defineProperty(window.navigator, "storage", {
      configurable: true,
      value: {
        estimate: async () => ({
          usage: 2 * 1024 * 1024,
          quota: 20 * 1024 * 1024,
        }),
      },
    });
  });

  await installStrictApiMock(
    page,
    "critical podcast downloads",
    async (route, url) => {
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      if (await fulfillEmptyTranscriptionJobsBatch(route)) return true;

      switch (url.pathname) {
        case "/api/podcast/episodes/batch": {
          const body = await readJsonBody<{ episode_ids: number[] }>(route);
          batchRequests.push(body);
          const ids = Array.isArray(body.episode_ids) ? body.episode_ids : [];
          await fulfillJson(
            route,
            ids.includes(offlineEpisodeId)
              ? [
                  {
                    episode: {
                      id: offlineEpisodeId,
                      title: "Downloaded Context Episode",
                      audio_url: "https://example.com/downloaded-context.mp3",
                      duration_seconds: 900,
                      position_seconds: 120,
                      progress_percent: 13,
                      is_finished: false,
                      transcript_status: "completed",
                      image_url: null,
                    },
                    feed: {
                      id: 85,
                      title: "Offline Feed",
                      image_url: null,
                    },
                  },
                ]
              : [],
          );
          return true;
        }
        case "/api/podcast/favorites/ids":
          await fulfillJson(route, { episode_ids: [] });
          return true;
        case "/api/podcast/local-list-command": {
          expect(route.request().method()).toBe("POST");
          const body = await readJsonBody<{
            kind: string;
            episode_id: number;
            favorite: boolean;
            operation_id: string;
          }>(route);
          expect(body).toMatchObject({
            kind: "favorite",
            episode_id: offlineEpisodeId,
            favorite: true,
          });
          expect(body.operation_id).toBeTruthy();
          favoriteAdds.push(body.episode_id!);
          await fulfillJson(route, {
            operation_id: body.operation_id,
            episode_id: body.episode_id,
            favorite: true,
            playlist: null,
            deleted: false,
          });
          return true;
        }
        default:
          return fulfillIdleInteractionRoute(route, url);
      }
    },
  );

  return { batchRequests, favoriteAdds, offlineEpisodeId };
}

async function mockPodcastPlaylistsApis(page: Page) {
  const creates: Array<Record<string, unknown>> = [];
  const deletes: string[] = [];
  let playlists = [
    {
      id: "pl-existing",
      name: "Focused Listening",
      is_default: false,
      created_at: "2026-06-28T07:00:00.000Z",
      updated_at: "2026-06-28T08:00:00.000Z",
      items: [],
    },
  ];

  await installAuthenticatedSession(page);
  await installStrictApiMock(
    page,
    "critical podcast playlists",
    async (route, url) => {
      if (
        url.pathname !== "/api/podcast/playlists" &&
        (await fulfillCommonAuthenticatedRoute(route, url))
      )
        return true;

      if (
        url.pathname === "/api/podcast/playlists" &&
        route.request().method() === "GET"
      ) {
        await fulfillJson(route, playlists);
        return true;
      }
      if (
        url.pathname === "/api/podcast/local-list-command" &&
        route.request().method() === "POST"
      ) {
        const body = await readJsonBody<{
          operation_id: string;
          kind: string;
          action: string;
          playlist_id: string;
          name: string;
        }>(route);
        expect(body.kind).toBe("playlist");
        expect(body.operation_id).toBeTruthy();
        expect(["create", "delete"]).toContain(body.action);
        if (body.action === "delete") {
          expect(body.playlist_id).toBe("pl-existing");
          deletes.push(body.playlist_id!);
          playlists = playlists.filter((item) => item.id !== body.playlist_id);
          await fulfillJson(route, {
            operation_id: body.operation_id,
            playlist: null,
            deleted: true,
            episode_id: null,
            favorite: null,
          });
        } else {
          creates.push(body);
          expect(body.playlist_id).toMatch(/^pl_[a-zA-Z0-9_-]+$/);
          const playlist = {
            id: body.playlist_id!,
            name: body.name!,
            is_default: false,
            created_at: "2026-06-29T00:00:00Z",
            updated_at: "2026-06-29T00:00:00Z",
            items: [],
          };
          playlists = [playlist, ...playlists];
          await fulfillJson(route, {
            operation_id: body.operation_id,
            playlist,
            deleted: false,
            episode_id: null,
            favorite: null,
          });
        }
        return true;
      }
      return fulfillIdleInteractionRoute(route, url);
    },
  );

  return { creates, deletes };
}

async function mockPodcastPlaylistDetailApis(page: Page) {
  const renames: Array<Record<string, unknown>> = [];
  const moves: Array<Record<string, unknown>> = [];
  const removals: Array<Record<string, unknown>> = [];
  const batchRequests: Array<Record<string, unknown>> = [];
  let playlist = {
    id: "pl-detail",
    name: "Detail Playlist",
    is_default: false,
    created_at: "2026-06-28T07:00:00.000Z",
    updated_at: "2026-06-28T08:00:00.000Z",
    items: [
      { episode_id: 9101, added_at: "2026-06-28T08:00:00.000Z" },
      { episode_id: 9102, added_at: "2026-06-28T08:05:00.000Z" },
    ],
  };
  const episodes = [
    {
      episode: {
        id: 9101,
        title: "Playlist Episode One",
        audio_url: "/api/podcast/episode/9101/audio",
        published_at: "2026-06-27T00:00:00.000Z",
        duration_seconds: 300,
        position_seconds: 0,
        image_url: null,
      },
      feed: { id: 91, title: "Detail Feed", image_url: null },
    },
    {
      episode: {
        id: 9102,
        title: "Playlist Episode Two",
        audio_url: "/api/podcast/episode/9102/audio",
        published_at: "2026-06-27T00:00:00.000Z",
        duration_seconds: 360,
        position_seconds: 0,
        image_url: null,
      },
      feed: { id: 91, title: "Detail Feed", image_url: null },
    },
  ];

  await installAuthenticatedSession(page);
  await installStrictApiMock(
    page,
    "critical podcast playlist detail",
    async (route, url) => {
      if (
        !["/api/podcast/playlists", "/api/podcast/favorites/ids"].includes(
          url.pathname,
        ) &&
        (await fulfillCommonAuthenticatedRoute(route, url))
      )
        return true;

      if (url.pathname === "/api/podcast/episodes/batch") {
        const body = await readJsonBody<{ episode_ids: number[] }>(route);
        batchRequests.push(body);
        const ids = Array.isArray(body.episode_ids) ? body.episode_ids : [];
        await fulfillJson(
          route,
          episodes.filter((item) => ids.includes(item.episode.id)),
        );
        return true;
      }

      if (url.pathname === "/api/podcast/favorites/ids") {
        await fulfillJson(route, { episode_ids: [] });
        return true;
      }

      if (
        url.pathname === "/api/podcast/playlists" &&
        route.request().method() === "GET"
      ) {
        await fulfillJson(route, [playlist]);
        return true;
      }
      if (
        url.pathname === "/api/podcast/local-list-command" &&
        route.request().method() === "POST"
      ) {
        const body = await readJsonBody<{
          operation_id: string;
          kind: string;
          action: string;
          playlist_id: string;
          episode_id: number;
          direction: string;
          name: string;
        }>(route);
        expect(body).toMatchObject({
          kind: "playlist",
          playlist_id: playlist.id,
        });
        expect(body.operation_id).toBeTruthy();
        expect(["rename", "move", "remove"]).toContain(body.action);
        if (body.action === "rename") {
          renames.push({ name: body.name });
          playlist = {
            ...playlist,
            name: body.name!,
            updated_at: "2026-06-29T00:00:00Z",
          };
        } else if (body.action === "move") {
          expect(body).toMatchObject({ episode_id: 9101, direction: "down" });
          moves.push({ episodeId: body.episode_id, direction: body.direction });
          playlist = {
            ...playlist,
            items: [...playlist.items].reverse(),
            updated_at: "2026-06-29T00:05:00Z",
          };
        } else {
          expect(body.episode_id).toBe(9102);
          removals.push({ episodeId: body.episode_id });
          playlist = {
            ...playlist,
            items: playlist.items.filter(
              (item) => item.episode_id !== body.episode_id,
            ),
            updated_at: "2026-06-29T00:10:00Z",
          };
        }
        await fulfillJson(route, {
          operation_id: body.operation_id,
          playlist,
          deleted: false,
          favorite: null,
          episode_id: null,
        });
        return true;
      }
      return fulfillIdleInteractionRoute(route, url);
    },
  );

  return { batchRequests, moves, removals, renames };
}

test("podcast feed opens an episode and starts normal playback", async ({
  page,
}) => {
  const { sessionStarts } = await mockPodcastApis(page);

  await page.goto("/podcast");

  await expect(page.getByText("Critical Feed")).toBeVisible();
  await page.getByText("Critical Feed").click();

  await expect(
    page.getByRole("heading", { name: "Critical Feed" }),
  ).toBeVisible();
  await expect(page.getByText("Critical Podcast Episode")).toBeVisible();

  await page.locator('button[title="Play"]').first().click();

  await expect.poll(() => sessionStarts).toHaveLength(1);
  expect(sessionStarts[0]).toMatchObject({
    episode_id: podcastEpisode.id,
    source_type: "channel",
    source_id: String(podcastFeed.id),
  });
  await expect
    .poll(async () =>
      (await readCommittedBusinessRows(page, "activity-sessions")).map(
        (row) => row.value,
      ),
    )
    .toContainEqual(
      expect.objectContaining({ episodeId: podcastEpisode.id, mode: "normal" }),
    );
  await expect(
    page.getByRole("button", { name: "Open current podcast list" }),
  ).toBeVisible();
});

test("saved publisher playback survives a stalled gateway and a late remote position", async ({
  page,
}) => {
  await mockPodcastApis(page, { realAudio: true });
  const pcm = Buffer.alloc(8000 * 2 * 60);
  const wav = Buffer.concat([
    createPcmS16leWavHeader(pcm.length, 8000, 1),
    pcm,
  ]);
  await page.route(podcastEpisode.audio_url, async (route) => {
    const start = Number(
      route
        .request()
        .headers()
        .range?.match(/^bytes=(\d+)-/)?.[1] ?? 0,
    );
    await route.fulfill({
      status: 206,
      contentType: "audio/wav",
      headers: {
        "Accept-Ranges": "bytes",
        "Content-Range": `bytes ${start}-${wav.length - 1}/${wav.length}`,
      },
      body: wav.subarray(start),
    });
  });
  const held = Promise.withResolvers<void>();
  let stalled = false;
  const calls = new Set<string>();
  await page.route("**/api/podcast/**", async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (stalled) {
      calls.add(path);
      await held.promise;
    }
    if (path === "/api/podcast/feed/7")
      return fulfillJson(route, {
        feed: podcastFeed,
        is_subscribed: true,
        total_episodes: 1,
        episodes: [
          {
            ...podcastEpisode,
            duration_seconds: 60,
            position_seconds: 30,
            position_updated_at_ms: Date.now() - 60000,
          },
        ],
      });
    if (path === "/api/podcast/episode/701/position")
      return fulfillJson(route, {
        exists: true,
        position_seconds: 49,
        is_finished: false,
        last_synced_at: new Date().toISOString(),
      });
    return route.fallback();
  });
  await page.goto("/podcast/feed/7");
  await expect(
    page.getByRole("heading", { name: podcastEpisode.title }),
  ).toBeVisible();
  await expect
    .poll(async () =>
      (await readCommittedBusinessRows(page, "podcast-episodes")).some(
        (row) => row.id === "701",
      ),
    )
    .toBe(true);
  await page.evaluate(async () => {
    const path = "/src/utils/localProgress.ts";
    const { savePositionLocal } = await import(/* @vite-ignore */ path);
    await savePositionLocal(701, 8);
  });
  stalled = true;
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect(
      page.getByRole("heading", { name: podcastEpisode.title }),
    ).toBeVisible();
    // Observe the real detached HTMLAudioElement without simulating media events.
    await page.evaluate(() => {
      const play = HTMLMediaElement.prototype.play;
      const starts: HTMLMediaElement[] = [];
      Object.assign(window, { podcastStarts: starts });
      HTMLMediaElement.prototype.play = function () {
        starts.push(this);
        return play.call(this);
      };
    });
    const clock = () =>
      page.evaluate(() => {
        const starts = (
          window as Window & { podcastStarts?: HTMLMediaElement[] }
        ).podcastStarts;
        const audio = starts?.[0];
        return {
          count: starts?.length,
          time: audio?.currentTime ?? 0,
          playing: audio?.paused === false,
          url: audio?.currentSrc,
        };
      });
    await page.locator('button[title="Play"]').first().click();
    await expect.poll(async () => (await clock()).time).toBeGreaterThan(8.1);
    const before = await clock();
    expect(before).toMatchObject({
      count: 1,
      playing: true,
      url: podcastEpisode.audio_url,
    });
    expect(before.time).toBeLessThan(15);
    expect(calls.has("/api/podcast/episodes/batch")).toBe(false);
    await expect
      .poll(() => calls.has("/api/podcast/episode/701/position"))
      .toBe(true);
    const response = page.waitForResponse(
      "**/api/podcast/episode/701/position",
    );
    stalled = false;
    held.resolve();
    await response;
    await expect
      .poll(async () => (await clock()).time)
      .toBeGreaterThan(before.time + 0.5);
    const after = await clock();
    expect(after).toMatchObject({ count: 1, playing: true });
    expect(after.time).toBeLessThan(20);
  } finally {
    held.resolve();
  }
});

test("expanded episode actions move mobile content but leave desktop content stationary", async ({
  page,
}) => {
  await mockPodcastApis(page);
  await page.setViewportSize({ width: 390, height: 800 });
  await page.goto("/podcast");
  await page.getByText("Critical Feed").click();
  const title = page.getByText("Critical Podcast Episode");
  await expect(title).toBeVisible();
  const x = () =>
    title.evaluate((element) => element.getBoundingClientRect().x);
  await page.addStyleTag({
    content: "*, *::before, *::after { transition-duration: 0s !important; }",
  });
  const initialX = await x();
  await title.dispatchEvent("pointerdown", {
    pointerType: "touch",
    clientX: 300,
  });
  await title.dispatchEvent("pointerup", {
    pointerType: "touch",
    clientX: 100,
  });
  await expect.poll(async () => (await x()) - initialX).toBeLessThan(-30);
  await page.setViewportSize({ width: 1100, height: 800 });
  const expandedX = await x();
  await title.dispatchEvent("pointerdown", {
    pointerType: "touch",
    clientX: 300,
  });
  await title.dispatchEvent("pointerup", {
    pointerType: "touch",
    clientX: 300,
  });
  await expect
    .poll(async () => Math.abs((await x()) - expandedX))
    .toBeLessThan(1);
});

test("Library Continue Listening resolves current playback and progress", async ({
  page,
}) => {
  const { sessionStarts } = await mockPodcastApis(page);
  await page.route("**/api/podcast/recently-played*", (route) =>
    fulfillJson(route, [
      {
        episode: {
          ...podcastEpisode,
          position_seconds: 60,
          audio_url: "https://example.test/expired-preview.mp3",
        },
        feed: podcastFeed,
      },
    ]),
  );
  let resolvedPosition = false;
  await page.route(
    `**/api/podcast/episode/${podcastEpisode.id}/position`,
    async (route) => {
      resolvedPosition = true;
      await fulfillJson(route, {
        position_seconds: 90,
        progress_percent: 50,
        is_finished: false,
      });
    },
  );
  await page.goto("/podcast");
  await page.getByRole("button", { name: /Critical Podcast Episode/ }).click();
  await expect.poll(() => sessionStarts).toHaveLength(1);
  expect(sessionStarts[0]).toMatchObject({
    episode_id: podcastEpisode.id,
    source_type: "single",
  });
  expect(resolvedPosition).toBe(true);
  await expect(
    page.getByRole("button", { name: "Open current podcast list" }),
  ).toBeVisible();
});

test("podcast footer toggles repeatedly with Space after playback loading", async ({
  page,
}) => {
  await mockPodcastApis(page);
  await page.addInitScript(() => {
    window.Audio.prototype.play = function () {
      Reflect.set(this, "paused", false);
      return new Promise<void>((resolve) => {
        window.setTimeout(() => {
          this.dispatchEvent(new Event("play"));
          this.dispatchEvent(new Event("playing"));
          resolve();
        }, 75);
      });
    };
  });

  await page.goto("/podcast");
  await page.getByText("Critical Feed").click();
  await expect(page.getByText("Critical Podcast Episode")).toBeVisible();
  await page.locator('button[title="Play"]').first().click();

  const footer = page
    .locator("div.fixed.inset-x-0.bottom-0")
    .filter({ hasText: "Critical Podcast Episode" });
  const footerToggle = footer.locator("button").nth(1);

  await expect(footerToggle.locator("svg.lucide-pause")).toBeVisible();
  await footerToggle.click();
  await expect(footerToggle.locator("svg.lucide-play")).toBeVisible();

  await page.keyboard.press("Space");
  await expect(footerToggle.locator("svg.lucide-pause")).toBeVisible();

  await page.keyboard.press("Space");
  await expect(footerToggle.locator("svg.lucide-play")).toBeVisible();
});

test("podcast search subscribes and previews a discovered feed", async ({
  page,
}) => {
  const { previews, subscriptions } = await mockPodcastSearchApis(page);

  await page.goto("/podcast/search");

  const searchInput = page.getByPlaceholder(
    "Search podcasts or paste a feed link…",
  );
  await expect(searchInput).toBeVisible();
  await searchInput.fill("context");
  await searchInput.press("Enter");

  await expect(
    page.getByRole("heading", { name: "Search Results" }),
  ).toBeVisible();
  await expect(page.getByText("Searchable Podcast")).toBeVisible();

  await page
    .getByRole("button", { name: "Subscribe to Searchable Podcast" })
    .click();

  await expect
    .poll(() => subscriptions)
    .toEqual([
      {
        rss_url: "https://example.com/searchable.xml",
        title: "Searchable Podcast",
      },
    ]);
  await expect(
    page.getByRole("button", { name: "Subscribed to Searchable Podcast" }),
  ).toBeVisible();

  await page.getByRole("heading", { name: "Searchable Podcast" }).click();

  await expect
    .poll(() => previews)
    .toEqual([{ rss_url: "https://example.com/searchable.xml" }]);
  await expect(page).toHaveURL(/\/podcast\/feed\/9/);
  await expect(
    page.getByRole("heading", { name: "Searchable Podcast" }),
  ).toBeVisible();
  await expect(page.getByText("Previewed Search Episode")).toBeVisible();
});

test("podcast favorites groups channels and removes a favorite episode", async ({
  page,
}) => {
  const { removals } = await mockPodcastFavoritesApis(page);

  await page.goto("/podcast/favorites");

  await expect(page.getByText("Favorite Context Episode")).toBeVisible();
  await expect(page.getByText("Saved Listening Episode")).toBeVisible();

  await page.getByRole("button", { name: "Group by channel" }).click();

  await expect(
    page.getByRole("button", { name: /Favorite Feed Alpha/ }),
  ).toBeVisible();
  await expect(
    page.getByRole("button", { name: /Favorite Feed Beta/ }),
  ).toBeVisible();

  await page
    .getByRole("button", { name: "Remove from favorites" })
    .first()
    .click();

  await expect.poll(() => removals).toEqual([8101]);
  await expect(page.getByText("Favorite Context Episode")).toHaveCount(0);
  await expect(page.getByText("Saved Listening Episode")).toBeVisible();
});

test("podcast downloads lists offline episodes and removes a download", async ({
  page,
}) => {
  const { batchRequests, favoriteAdds, offlineEpisodeId } =
    await mockPodcastDownloadsApis(page);

  await page.goto("/podcast/downloads");

  await expect(page.getByText("Downloaded Context Episode")).toBeVisible();
  await expect(page.getByText("Offline Feed")).toBeVisible();
  await expect(
    page.getByRole("status", { name: "Offline downloads status" }),
  ).toContainText("1 episode");
  await expect(page.getByText("Transcript Ready")).toBeVisible();
  await expect
    .poll(() =>
      batchRequests.some(
        (request) =>
          Array.isArray(request.episode_ids) &&
          request.episode_ids.length === 1 &&
          request.episode_ids[0] === offlineEpisodeId,
      ),
    )
    .toBe(true);

  await page.getByRole("button", { name: "Add to favorites" }).click();

  await expect.poll(() => favoriteAdds).toEqual([offlineEpisodeId]);
  await expect(
    page.getByRole("button", { name: "Remove from favorites" }),
  ).toBeVisible();

  await page.getByRole("button", { name: "Delete downloaded episode" }).click();
  const removal = page.getByRole("dialog", {
    name: "Delete download?",
    exact: true,
  });
  await expect(removal).toContainText("Downloaded Context Episode");
  await removal.getByRole("button", { name: "Remove", exact: true }).click();

  await expect(page.getByText("No downloaded episodes")).toBeVisible();
  await expect(
    page.getByRole("button", { name: "Browse Library" }),
  ).toBeVisible();
  await expect
    .poll(async () =>
      page.evaluate(() =>
        Object.entries(window.localStorage)
          .filter(([key]) => key.startsWith("offline_episodes::"))
          .map(([, value]) => value),
      ),
    )
    .toEqual(["[]"]);
});

test("podcast playlists can delete an existing playlist and create a new one", async ({
  page,
}) => {
  const { creates, deletes } = await mockPodcastPlaylistsApis(page);

  await page.goto("/podcast/playlists");

  await expect(page.getByText("Focused Listening")).toBeVisible();
  await expect(page.getByText("1 playlist")).toBeVisible();
  await page
    .getByRole("button", { name: "More options for Focused Listening" })
    .click();
  await page
    .getByRole("button", { name: "Delete playlist Focused Listening" })
    .click();
  const deletion = page.getByRole("dialog", {
    name: "Delete Focused Listening?",
    exact: true,
  });
  await expect(deletion).toBeVisible();
  expect(deletes).toEqual([]);
  await deletion.getByRole("button", { name: "Delete", exact: true }).click();

  await expect.poll(() => deletes).toEqual(["pl-existing"]);
  await expect(page.getByText("No playlists yet")).toBeVisible();

  await page.getByRole("button", { name: "New playlist" }).click();
  await page.getByPlaceholder("Playlist name").fill("Context Queue");
  await page.getByRole("button", { name: "Create" }).click();

  await expect
    .poll(() => creates)
    .toEqual([
      expect.objectContaining({
        kind: "playlist",
        action: "create",
        name: "Context Queue",
        playlist_id: expect.stringMatching(/^pl_[a-zA-Z0-9_-]+$/),
        operation_id: expect.any(String),
      }),
    ]);
  // Local create owns its stable ID before HTTP; replay cannot substitute one.
  await expect(page).toHaveURL(`/podcast/playlist/${creates[0].playlist_id}`);
  await expect(page.getByText("This playlist is empty.")).toBeVisible();
});

test("podcast playlist detail reorders and removes episodes", async ({
  page,
}) => {
  const { batchRequests, moves, removals } =
    await mockPodcastPlaylistDetailApis(page);

  await page.goto("/podcast/playlist/pl-detail");

  await expect(page.getByText("Playlist Episode One")).toBeVisible();
  await expect(page.getByText("Playlist Episode Two")).toBeVisible();
  await expect
    .poll(() => batchRequests)
    .toEqual([{ episode_ids: [9101, 9102] }]);

  const reorderHandle = page.getByRole("button", {
    name: "Reorder Playlist Episode One",
  });
  const targetHandle = page.getByRole("button", {
    name: "Reorder Playlist Episode Two",
  });
  const sourceBox = await reorderHandle.boundingBox();
  const targetBox = await targetHandle.boundingBox();
  if (!sourceBox || !targetBox) {
    throw new Error("Playlist drag handles are not visible");
  }
  const sourceX = sourceBox.x + sourceBox.width / 2;
  const sourceY = sourceBox.y + sourceBox.height / 2;
  await page.mouse.move(sourceX, sourceY);
  await page.mouse.down();
  await page.mouse.move(sourceX, sourceY + 10, { steps: 3 });
  await expect(page.getByRole("status")).toContainText(
    "was moved over droppable area 9101",
  );
  await page.mouse.move(
    targetBox.x + targetBox.width / 2,
    targetBox.y + targetBox.height / 2,
    { steps: 8 },
  );
  await expect(page.getByRole("status")).toContainText(
    "was moved over droppable area 9102",
  );
  await page.mouse.up();

  await expect
    .poll(() => moves)
    .toEqual([{ episodeId: 9101, direction: "down" }]);

  await page
    .getByRole("button", { name: "Remove Playlist Episode Two" })
    .click();

  await expect.poll(() => removals).toEqual([{ episodeId: 9102 }]);
  await expect(page.getByText("Playlist Episode Two")).toHaveCount(0);
  await expect
    .poll(async () =>
      (await readCommittedBusinessRows(page, "podcast-memberships"))
        .filter((row) => row.id === "playlist:pl-detail")
        .map((row) => row.value),
    )
    .toContainEqual(
      expect.objectContaining({
        playlist: expect.objectContaining({
          items: [expect.objectContaining({ episode_id: 9101 })],
        }),
      }),
    );
});
