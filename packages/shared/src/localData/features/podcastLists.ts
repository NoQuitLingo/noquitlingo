import {
  apiGet,
  apiPost,
  ApiError,
  authService,
  bindLocalPodcastLists,
  podcastApi,
  type PodcastFavoriteItem,
  type PodcastListCommand,
  type PodcastPlaylist,
  type PodcastListReadOptions,
  type PodcastRecordInput,
} from "@lumoralingo/api";
import {
  projectPodcastPlaylist,
  projectPodcastFavorites,
} from "../../clientCache/resources/podcastLibrary";
import { newReadingProgressWriteId } from "../../utils/readingProgressOutbox";
import {
  LocalDataError,
  type LocalReadContext,
  type LocalRecord,
  type LocalResource,
  type LocalCursor,
  type LocalBatch,
} from "../contracts";
import {
  projectedRecord,
  readRecord,
  readRecords,
  newestFirst,
} from "../records";
import {
  getLocalDataRuntime,
  readLocalResource as available,
  type LocalDataRuntime,
} from "../runtime";
import { defineFeatureData } from "../registry";
import { ingestPodcastRecords, type SavedPodcastEpisode } from "./podcast";
import type { CachedPodcastFeed } from "../../clientCache/resources/podcastCatalog";

export const podcastListsData = defineFeatureData({
  id: "podcast-lists",
  preparation: {
    mode: "coordinated",
    owner: "registerPodcastLists",
    detail:
      "Sync favorite membership, playlists and episode pages without retiring membership from a partial page.",
  },
  resources: [
    {
      id: "favorites",
      policy: "synced-records",
      owner: "podcast-lists",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
    {
      id: "playlists",
      policy: "synced-records",
      owner: "podcast-lists",
      representation: 1,
      platforms: ["mobile", "desktop", "browser"],
    },
  ],
  commands: [{ id: "podcast.lists", mode: "local", owner: "podcast-lists" }],
});
interface Favorite {
  episodeId: number;
  favorite: boolean;
  favoritedAt: string;
}
interface PlaylistValue {
  playlist: PodcastPlaylist;
  deleted: boolean;
  syncStatus?: "conflict" | "restricted";
}
const favoritesId = "podcast:favorite-membership",
  playlistsId = "podcast:playlists",
  editsId = "podcast:lists:edits";
const editMarker = (id: string) => ({
  id: editsId,
  recipe: 1,
  cursor: null,
  snapshot: id,
  coverage: "complete" as const,
  synchronizedAt: Date.now(),
});
const acquisitionFence = async (context: LocalReadContext) => ({
  id: editsId,
  snapshot: (await context.checkpoint(editsId))?.snapshot ?? null,
});
const favoriteKey = (id: number) => `favorite:${id}`;
const playlistKey = (id: string) => `playlist:${id}`;
const collections = [
  "podcast-memberships",
  "podcast-episodes",
  "podcast-feeds",
] as const;
async function members(
  context: LocalReadContext,
  parent: string,
  maxRows = Infinity,
) {
  const rows: LocalRecord[] = [];
  let after: LocalCursor | undefined;
  do {
    const page = await context.query({
      collection: "podcast-memberships",
      parent,
      after,
      limit: Math.min(200, maxRows - rows.length),
    });
    rows.push(...page.records);
    after = page.next ?? undefined;
  } while (after && rows.length < maxRows);
  return rows;
}
function favoriteRecord(value: Favorite) {
  return projectedRecord(
    "podcast-memberships",
    favoriteKey(value.episodeId),
    value,
    {
      parent: value.favorite ? "favorites" : "favorites-removed",
      order: newestFirst(value.favoritedAt, value.episodeId),
    },
  );
}
function playlistRecord(value: PlaylistValue) {
  return projectedRecord(
    "podcast-memberships",
    playlistKey(value.playlist.id),
    value,
    {
      parent: value.deleted ? "playlists-removed" : "playlists",
      order: newestFirst(value.playlist.updated_at, 0),
      search: value.playlist.name,
    },
  );
}
async function commitRows(
  context: LocalReadContext,
  rows: LocalRecord[],
  ifCheckpoint?: LocalBatch["ifCheckpoint"],
) {
  for (let index = 0; index < rows.length; index += 200)
    await context.commit({
      origin: "remote",
      upserts: rows.slice(index, index + 200),
      ifCheckpoint,
    });
}
export async function synchronizeFavoriteMembership(context: LocalReadContext) {
  const fence = await acquisitionFence(context);
  const response = await apiGet<number[] | { episode_ids: number[] }>(
    "/api/podcast/favorites/ids",
    { signal: context.signal },
  );
  const ids = Array.isArray(response) ? response : response.episode_ids;
  if (
    !Array.isArray(ids) ||
    ids.some((id) => !Number.isSafeInteger(id) || id < 1)
  )
    throw new LocalDataError("invalid-data");
  const retained = new Set(ids),
    previous = await members(context, "favorites");
  const existing = new Map(
    (
      await readRecords(context, "podcast-memberships", ids.map(favoriteKey))
    ).map((row) => [row.id, row.value as unknown as Favorite]),
  );
  await commitRows(
    context,
    ids.map((episodeId) =>
      favoriteRecord({
        episodeId,
        favorite: true,
        favoritedAt:
          existing.get(favoriteKey(episodeId))?.favoritedAt ??
          "1970-01-01T00:00:00Z",
      }),
    ),
    fence,
  );
  // The single membership response is a complete authoritative snapshot. Offset
  // pages below never infer deletion; pending local edits are protected by storage.
  await commitRows(
    context,
    previous.flatMap((row) => {
      const value = row.value as unknown as Favorite;
      return retained.has(value.episodeId)
        ? []
        : [favoriteRecord({ ...value, favorite: false })];
    }),
    fence,
  );
  await context.commit({
    origin: "remote",
    ifCheckpoint: fence,
    checkpoint: {
      id: favoritesId,
      recipe: 1,
      cursor: null,
      coverage: "complete",
      snapshot: null,
      synchronizedAt: Date.now(),
    },
  });
}
export function podcastFavoriteIdsLocalResource(): LocalResource<number[]> {
  return {
    id: favoritesId,
    feature: "podcast-lists",
    collections,
    async read(context) {
      const rows = await members(context, "favorites"),
        checkpoint = await context.checkpoint(favoritesId);
      const hasLocalHistory =
        rows.length > 0 ||
        (
          await context.query({
            collection: "podcast-memberships",
            parent: "favorites-removed",
            limit: 1,
          })
        ).records.length > 0;
      return {
        data:
          checkpoint || hasLocalHistory
            ? rows.map((row) => (row.value as unknown as Favorite).episodeId)
            : undefined,
        complete: checkpoint?.coverage === "complete",
      };
    },
    synchronize: synchronizeFavoriteMembership,
  };
}
export function podcastFavoritesLocalResource(
  limit = 200,
  offset = 0,
): LocalResource<PodcastFavoriteItem[]> {
  if (
    !Number.isSafeInteger(limit) ||
    limit < 1 ||
    limit > 500 ||
    !Number.isSafeInteger(offset) ||
    offset < 0
  )
    throw new LocalDataError("invalid-data");
  return {
    id: "podcast:favorite-episodes",
    queryKey: `${favoritesId}:${offset}:${limit}`,
    feature: "podcast-lists",
    collections,
    async read(context) {
      // Presentation needs only this ordered window. Complete ID inventory and
      // authoritative reconciliation still use the unbounded membership owner.
      const membership = await members(context, "favorites", offset + limit),
        checkpoint = await context.checkpoint(favoritesId);
      if (
        !membership.length &&
        !checkpoint &&
        !(
          await context.query({
            collection: "podcast-memberships",
            parent: "favorites-removed",
            limit: 1,
          })
        ).records.length
      )
        return { complete: false };
      const selected = membership
        .slice(offset, offset + limit)
        .map((row) => row.value as unknown as Favorite);
      const episodes = new Map(
        (
          await readRecords(
            context,
            "podcast-episodes",
            selected.map((item) => String(item.episodeId)),
          )
        ).map((row) => [row.id, row.value as unknown as SavedPodcastEpisode]),
      );
      const feeds = new Map(
        (
          await readRecords(
            context,
            "podcast-feeds",
            [...episodes.values()].map((item) => String(item.feed_id)),
          )
        ).map((row) => [row.id, row.value as unknown as CachedPodcastFeed]),
      );
      const items = selected.flatMap((item): PodcastFavoriteItem[] => {
        const saved = episodes.get(String(item.episodeId)),
          feed = saved && feeds.get(String(saved.feed_id));
        if (!saved || !feed) return [];
        const {
          detail: _detail,
          preview,
          transcript_available,
          ...episode
        } = saved;
        return [
          {
            episode: {
              ...episode,
              ...preview,
              transcript_status: transcript_available ? "completed" : "none",
            },
            feed,
            favorited_at: item.favoritedAt,
          },
        ];
      });
      return {
        data: selected.length && !items.length ? undefined : items,
        complete:
          checkpoint?.coverage === "complete" &&
          items.length === selected.length,
      };
    },
    async synchronize(context) {
      await synchronizeFavoriteMembership(context);
      await synchronizeFavoritePage(context, offset);
    },
  };
}
async function synchronizeFavoritePage(
  context: LocalReadContext,
  requestedOffset?: number,
) {
  const checkpoint = await context.checkpoint("podcast:favorite-episodes");
  const offset =
    requestedOffset ??
    (checkpoint?.coverage === "partial"
      ? Number((checkpoint.cursor as { offset: number }).offset)
      : 0);
  const fence = await acquisitionFence(context);
  const raw = await apiGet<PodcastFavoriteItem[]>(
    `/api/podcast/favorites?limit=50&offset=${offset}`,
    { signal: context.signal },
  );
  const items = projectPodcastFavorites(raw);
  await ingestPodcastRecords(context, raw);
  const current = new Map(
    (
      await readRecords(
        context,
        "podcast-memberships",
        items.map((item) => favoriteKey(item.episode.id)),
      )
    ).map((row) => [row.id, row.value as unknown as Favorite]),
  );
  await commitRows(
    context,
    items.flatMap((item) => {
      const value = current.get(favoriteKey(item.episode.id));
      return value?.favorite
        ? [
            favoriteRecord({
              ...value,
              favoritedAt: item.favorited_at ?? value.favoritedAt,
            }),
          ]
        : [];
    }),
    fence,
  );
  const more = items.length === 50;
  if (requestedOffset !== undefined) return more;
  await context.commit({
    origin: "remote",
    checkpoint: {
      id: "podcast:favorite-episodes",
      recipe: 1,
      cursor: { offset: offset + items.length },
      coverage: more ? "partial" : "complete",
      snapshot: null,
      synchronizedAt: Date.now(),
    },
  });
  return more;
}
export async function synchronizePlaylists(context: LocalReadContext) {
  const fence = await acquisitionFence(context);
  const raw = await apiGet<unknown>("/api/podcast/playlists", {
    signal: context.signal,
  });
  if (!Array.isArray(raw)) throw new LocalDataError("invalid-data");
  const playlists = raw
    .map(projectPodcastPlaylist)
    .filter((item) => !item.is_default);
  const existing = await members(context, "playlists"),
    ids = new Set(playlists.map((item) => item.id));
  await commitRows(
    context,
    playlists.map((playlist) => playlistRecord({ playlist, deleted: false })),
    fence,
  );
  await commitRows(
    context,
    existing.flatMap((row) => {
      const value = row.value as unknown as PlaylistValue;
      return ids.has(value.playlist.id)
        ? []
        : [playlistRecord({ ...value, deleted: true })];
    }),
    fence,
  );
  await context.commit({
    origin: "remote",
    ifCheckpoint: fence,
    checkpoint: {
      id: playlistsId,
      recipe: 1,
      cursor: null,
      coverage: "complete",
      snapshot: null,
      synchronizedAt: Date.now(),
    },
  });
}
export function podcastPlaylistsLocalResource(): LocalResource<
  PodcastPlaylist[]
> {
  return {
    id: playlistsId,
    feature: "podcast-lists",
    collections,
    async read(context) {
      const rows = await members(context, "playlists"),
        checkpoint = await context.checkpoint(playlistsId);
      const hasLocalHistory =
        rows.length > 0 ||
        (
          await context.query({
            collection: "podcast-memberships",
            parent: "playlists-removed",
            limit: 1,
          })
        ).records.length > 0;
      return {
        data:
          hasLocalHistory || checkpoint
            ? rows.map(
                (row) => (row.value as unknown as PlaylistValue).playlist,
              )
            : undefined,
        complete: !!checkpoint,
      };
    },
    synchronize: synchronizePlaylists,
  };
}
export async function readPodcastPlaylists(
  options: PodcastListReadOptions = {},
) {
  const runtime = getLocalDataRuntime();
  if (!runtime) throw new LocalDataError("storage-unavailable");
  return available(runtime, podcastPlaylistsLocalResource(), options);
}
export function subscribePodcastLists(
  changed: () => void,
  retired: () => void,
) {
  const runtime = getLocalDataRuntime();
  if (!runtime) return () => undefined;
  let admission = runtime.getAdmission();
  const checkpoints = new Set([
    favoritesId,
    playlistsId,
    editsId,
    "podcast:favorite-episodes",
    "podcast:playlist-episodes",
  ]);
  return runtime.subscribe((event) => {
    const current = runtime.getAdmission();
    // An absent change also announces sync start/idle/deferred state. Only an
    // actual admission transition can withdraw already admitted list contents.
    if (
      admission?.scope !== current?.scope ||
      admission?.epoch !== current?.epoch
    ) {
      const previous = admission;
      admission = current;
      if (previous) retired();
      if (current) changed();
      return;
    }
    if (
      event?.kind === "commit" &&
      event.scope === admission?.scope &&
      (event.collections.some((item) =>
        collections.includes(item as (typeof collections)[number]),
      ) ||
        event.checkpoints?.some((id) => checkpoints.has(id)) ||
        (!event.collections.length && event.checkpoints === undefined))
    )
      changed();
  });
}
export function registerPodcastLists(runtime: LocalDataRuntime) {
  const writes = new Map<string, Promise<unknown>>();
  const edit = (
    input: PodcastListCommand,
    record?: PodcastRecordInput,
  ): Promise<PodcastPlaylist | undefined> => {
    const isCurrent = authService.captureLocalAdmissionGuard(),
      epoch = runtime.getAdmission()?.epoch;
    const command = JSON.parse(JSON.stringify(input)) as PodcastListCommand;
    const key =
      command.kind === "favorite"
        ? favoriteKey(command.episode_id)
        : playlistKey(command.playlist_id);
    const operationId = newReadingProgressWriteId();
    const work = (writes.get(key) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const context = await runtime.context();
        if (!isCurrent() || epoch !== runtime.getAdmission()?.epoch)
          throw new LocalDataError("retired");
        if (
          "episode_id" in command &&
          (!Number.isSafeInteger(command.episode_id) || command.episode_id < 1)
        )
          throw new LocalDataError("invalid-data");
        const previous = await readRecord(context, "podcast-memberships", key),
          now = new Date().toISOString();
        let row: LocalRecord, playlist: PodcastPlaylist | undefined;
        if (command.kind === "favorite") {
          if (command.favorite && record) {
            if (record.episode.id !== command.episode_id)
              throw new LocalDataError("invalid-data");
            // Preview does not acquire a local feed page. Retain just the saved
            // episode and its feed so Favorites can display it before replay.
            await ingestPodcastRecords(context, [record]);
            if (!isCurrent()) throw new LocalDataError("retired");
          }
          row = favoriteRecord({
            episodeId: command.episode_id,
            favorite: command.favorite,
            favoritedAt: now,
          });
        } else {
          if (
            !/^[a-zA-Z0-9_-]{1,200}$/.test(command.playlist_id) ||
            command.playlist_id.startsWith("pl_default_queue_")
          )
            throw new LocalDataError("invalid-data");
          if ("name" in command) {
            command.name = command.name.trim();
            if (!command.name || command.name.length > 512)
              throw new LocalDataError("invalid-data");
          }
          const prior = previous?.value as unknown as PlaylistValue | undefined;
          if (command.action !== "create" && (!prior || prior.deleted))
            throw new LocalDataError("conflict");
          if (command.action === "create" && prior)
            throw new LocalDataError("conflict");
          playlist =
            command.action === "create"
              ? {
                  id: command.playlist_id,
                  name: command.name,
                  created_at: now,
                  updated_at: now,
                  items: [],
                }
              : (JSON.parse(
                  JSON.stringify(prior!.playlist),
                ) as PodcastPlaylist);
          if (command.action === "rename") playlist.name = command.name;
          if (
            command.action === "add" &&
            !playlist.items.some(
              (item) => item.episode_id === command.episode_id,
            )
          )
            playlist.items.push({
              episode_id: command.episode_id,
              added_at: now,
            });
          if (command.action === "remove")
            playlist.items = playlist.items.filter(
              (item) => item.episode_id !== command.episode_id,
            );
          if (command.action === "move") {
            const index = playlist.items.findIndex(
                (item) => item.episode_id === command.episode_id,
              ),
              destination = index + (command.direction === "up" ? -1 : 1);
            if (
              index >= 0 &&
              destination >= 0 &&
              destination < playlist.items.length
            )
              [playlist.items[index], playlist.items[destination]] = [
                playlist.items[destination],
                playlist.items[index],
              ];
          }
          playlist.updated_at = now;
          row = playlistRecord({
            playlist,
            deleted: command.action === "delete",
          });
        }
        await context.commit({
          origin: "local",
          checkpoint: editMarker(operationId),
          upserts: [row],
          operation: {
            id: operationId,
            command: "podcast.lists",
            collection: row.collection,
            entityId: row.id,
            payload: projectedRecord(row.collection, row.id, {
              command: { ...command, operation_id: operationId },
              local: row.value,
            }).value,
            basis: null,
          },
        });
        void runtime.flush().catch(() => undefined);
        return playlist;
      })
      .finally(() => {
        if (writes.get(key) === work) writes.delete(key);
      });
    writes.set(key, work);
    return work;
  };
  runtime.registerCommand({
    id: "podcast.lists",
    async execute(operation, context) {
      const payload = operation.payload as unknown as {
        command: PodcastListCommand & { operation_id: string };
        local: Favorite | PlaylistValue;
      };
      try {
        const receipt = await apiPost<{
          operation_id: string;
          playlist: unknown;
          favorite: boolean | null;
          episode_id: number | null;
          deleted: boolean;
        }>("/api/podcast/local-list-command", payload.command, {
          signal: context.signal,
        });
        if (receipt.operation_id !== operation.id)
          throw new LocalDataError("invalid-data");
        const row =
          payload.command.kind === "favorite"
            ? favoriteRecord({
                ...(payload.local as Favorite),
                favorite: receipt.favorite === true,
              })
            : playlistRecord(
                receipt.deleted
                  ? { ...(payload.local as PlaylistValue), deleted: true }
                  : {
                      playlist: projectPodcastPlaylist(receipt.playlist),
                      deleted: false,
                    },
              );
        return {
          status: "acknowledged",
          checkpoint: editMarker(`${operation.id}:ack`),
          records: [row],
        };
      } catch (error) {
        if (
          error instanceof ApiError &&
          [400, 403, 404, 409, 410, 422].includes(error.status)
        )
          return { status: error.status === 403 ? "restricted" : "conflict" };
        throw error;
      }
    },
  });
  const unbind = bindLocalPodcastLists({
    favoriteIds: () => available(runtime, podcastFavoriteIdsLocalResource()),
    favorites: (limit, offset) =>
      available(runtime, podcastFavoritesLocalResource(limit, offset)),
    playlists: (options) =>
      available(runtime, podcastPlaylistsLocalResource(), options),
    async playlist(id) {
      const context = await runtime.context();
      let row = await readRecord(
        context,
        "podcast-memberships",
        playlistKey(id),
      );
      if (!row) {
        await runtime.synchronize(podcastPlaylistsLocalResource(), true);
        row = await readRecord(context, "podcast-memberships", playlistKey(id));
      }
      const value = row?.value as unknown as PlaylistValue | undefined;
      if (!value || value.deleted)
        throw new ApiError(404, "podcast_playlist_unavailable");
      return value.playlist;
    },
    async create(name) {
      return (await edit({
        kind: "playlist",
        action: "create",
        playlist_id: `pl_${newReadingProgressWriteId().replace(/[^a-zA-Z0-9_-]/g, "-")}`,
        name,
      }))!;
    },
    edit,
  });
  const removers = [
    podcastFavoriteIdsLocalResource(),
    podcastPlaylistsLocalResource(),
  ].map((resource) =>
    runtime.registerRecipe({
      id: resource.id,
      feature: "podcast-lists",
      kind: "metadata",
      run: async () => {
        await runtime.synchronize<unknown>(resource);
        return false;
      },
    }),
  );
  removers.push(
    runtime.registerRecipe({
      id: "podcast:favorite-episodes",
      feature: "podcast-lists",
      kind: "metadata",
      run: synchronizeFavoritePage,
    }),
  );
  removers.push(
    runtime.registerRecipe({
      id: "podcast:playlist-episodes",
      feature: "podcast-lists",
      kind: "metadata",
      async run(context) {
        const lists =
          (await podcastPlaylistsLocalResource().read(context)).data ?? [];
        const ids = [
          ...new Set(
            lists.flatMap((item) =>
              item.items.map((entry) => entry.episode_id),
            ),
          ),
        ];
        const checkpoint = await context.checkpoint(
          "podcast:playlist-episodes",
        );
        const offset =
          checkpoint?.coverage === "partial"
            ? Number((checkpoint.cursor as { offset: number }).offset)
            : 0;
        const batch = ids.slice(offset, offset + 50);
        if (batch.length)
          await ingestPodcastRecords(
            context,
            await podcastApi.getEpisodesBatch(batch),
          );
        const more = offset + batch.length < ids.length;
        await context.commit({
          origin: "remote",
          checkpoint: {
            id: "podcast:playlist-episodes",
            recipe: 1,
            cursor: { offset: offset + batch.length },
            coverage: more ? "partial" : "complete",
            snapshot: null,
            synchronizedAt: Date.now(),
          },
        });
        return more;
      },
    }),
  );
  return () => {
    unbind();
    removers.forEach((remove) => remove());
  };
}
