import { afterEach, describe, expect, it, vi } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { createSqliteLocalDataStorage } from "../sqliteStorage";
import type { LocalReadContext } from "../contracts";
import type { CacheSqlConnection } from "../../clientCache/sqliteStorage";
import { createCacheScope } from "../../clientCache/identity";
import {
  ingestPodcastRecords,
  podcastFeedLocalResource,
  podcastSubscriptionsLocalResource,
  synchronizePodcastFeed,
} from "./podcast";
import { libraryPageLocalResource, synchronizeLibraryPage } from "./library";
import { projectSourceShelfItem } from "../../clientCache/resources/sourceLibrary";
import { projectSourceOpenTarget } from "../../utils/sourceOpenTarget";
import { projectedRecord } from "../records";

const databases: DatabaseSync[] = [];
afterEach(() => {
  databases.splice(0).forEach((database) => database.close());
});
async function context(compound = false): Promise<LocalReadContext> {
  const database = new DatabaseSync(":memory:");
  databases.push(database);
  const sql: CacheSqlConnection = {
    async run(query, values = []) {
      database.prepare(query).run(...values);
    },
    async all<T>(query: string, values = []) {
      return database.prepare(query).all(...values) as T[];
    },
  };
  const storage = await createSqliteLocalDataStorage({
    ...sql,
    async transaction(work) {
      database.exec("BEGIN IMMEDIATE");
      try {
        const result = await work(sql);
        database.exec("COMMIT");
        return result;
      } catch (error) {
        database.exec("ROLLBACK");
        throw error;
      }
    },
  });
  const scope = createCacheScope("https://backend.test", "saved-profile"),
    generation = await storage.admit(scope);
  return {
    scope,
    signal: new AbortController().signal,
    query: (query) => storage.query(scope, query),
    checkpoint: (id) => storage.checkpoint(scope, id),
    ...(compound
      ? {
          checkpointIdPage: (
            query: Parameters<
              NonNullable<LocalReadContext["checkpointIdPage"]>
            >[0],
          ) => storage.checkpointIdPage!(scope, query),
        }
      : {}),
    commit: (batch) => storage.apply(scope, generation, batch),
  };
}
const episode = (id: number) => ({
  id,
  guid: `episode-${id}`,
  title: `Episode ${id}`,
  audio_url: `https://audio.test/${id}.mp3`,
  description: `Description ${id}`,
  published_at: new Date(1_000_000 * id).toISOString(),
  transcript_status: "none",
});

describe("retained catalog journeys", () => {
  it.each([false, true])(
    "preserves subscription membership across bounded reads (compound %s)",
    async (compound) => {
      const ctx = await context(compound);
      const resource = podcastSubscriptionsLocalResource(async () => {
        throw new Error("offline");
      });
      expect(await resource.read(ctx)).toEqual({ complete: false });
      const checkpoint = {
        id: "podcast:subscriptions",
        recipe: 1,
        cursor: { ids: [] as string[] },
        coverage: "complete" as const,
        snapshot: null,
        synchronizedAt: 1,
      };
      await ctx.commit({ origin: "remote", checkpoint });
      expect(await resource.read(ctx)).toEqual({ data: [], complete: true });
      const numbers = Array.from({ length: 205 }, (_, i) => i + 1);
      const rows = numbers.map((id) =>
        projectedRecord("podcast-feeds", String(id), {
          id,
          title: `Feed ${id}`,
        }),
      );
      for (let offset = 0; offset < rows.length; offset += 200)
        await ctx.commit({
          origin: "remote",
          upserts: rows.slice(offset, offset + 200),
        });
      const ordered = [...numbers].reverse();
      await ctx.commit({
        origin: "remote",
        checkpoint: { ...checkpoint, cursor: { ids: ordered.map(String) } },
      });
      let value = await resource.read(ctx);
      expect(value.data?.map((feed) => feed.id)).toEqual(ordered);
      expect(value.complete).toBe(true);
      await ctx.commit({
        origin: "remote",
        checkpoint: {
          ...checkpoint,
          cursor: { ids: ["missing", "2", "1", "2"] },
        },
      });
      value = await resource.read(ctx);
      expect(value.data?.map((feed) => feed.id)).toEqual([2, 1, 2]);
      expect(value.complete).toBe(false);
    },
  );
  it("does not hide a failed compound read behind fallback or stale membership dependencies", async () => {
    const ctx = await context(true);
    await ctx.commit({
      origin: "remote",
      upserts: [projectedRecord("podcast-feeds", "1", { id: 1, title: "One" })],
      checkpoint: {
        id: "podcast:subscriptions",
        recipe: 1,
        cursor: { ids: ["1"] },
        coverage: "complete",
        snapshot: null,
        synchronizedAt: 1,
      },
    });
    const resource = podcastSubscriptionsLocalResource(async () => {
      throw new Error("offline");
    });
    await resource.read(ctx);
    const change = {
      scope: ctx.scope,
      generation: 1,
      kind: "commit" as const,
      collections: ["podcast-feeds" as const],
      records: [{ collection: "podcast-feeds" as const, id: "2" }],
    };
    expect(resource.shouldReread?.(change)).toBe(false);
    const failure = new Error("storage failure");
    ctx.checkpointIdPage = vi.fn().mockRejectedValue(failure);
    const fallback = vi.spyOn(ctx, "checkpoint");
    await expect(resource.read(ctx)).rejects.toBe(failure);
    expect(fallback).not.toHaveBeenCalled();
    expect(resource.shouldReread?.(change)).toBe(true);
  });
  it("opens all five acquired pages while head synchronization fails offline", async () => {
    const ctx = await context();
    const request = async (url: string) => {
      const offset = Number(
        new URL(url, "https://backend.test").searchParams.get("offset"),
      );
      return Response.json({
        feed: { id: 1, title: "Feed", rss_url: "https://feed.test/rss" },
        total_episodes: 230,
        episodes: Array.from(
          { length: Math.min(50, 230 - offset) },
          (_, index) => episode(offset + index + 1),
        ),
      });
    };
    for (let page = 0; page < 5; page++)
      await synchronizePodcastFeed(ctx, request, 1);
    const offline = async (): Promise<Response> => {
      throw new TypeError("offline");
    };
    const resource = podcastFeedLocalResource(offline, {
      feedId: 1,
      query: "",
      filter: "all",
      limit: 250,
    });
    await expect(resource.synchronize(ctx)).rejects.toThrow();
    const saved = await resource.read(ctx);
    expect(saved.data?.episodes).toHaveLength(230);
    expect(saved.data?.hasMoreLocal).toBe(false);
    expect(saved.data?.episodes.every((row) => row.preview === undefined)).toBe(
      true,
    );
    const search = await podcastFeedLocalResource(offline, {
      feedId: 1,
      query: "Episode 229",
      filter: "all",
      limit: 50,
    }).read(ctx);
    expect(search.data?.episodes.map((row) => row.id)).toEqual([229]);
  });
  it("previews only known progress in the local search window until the filter is acquired", async () => {
    const ctx = await context();
    const feed = { id: 1, title: "Feed" };
    await ingestPodcastRecords(ctx, [
      {
        feed,
        episode: { ...episode(1), position_seconds: 0, is_finished: false },
      },
      {
        feed,
        episode: { ...episode(2), position_seconds: 0, is_finished: true },
      },
      { feed, episode: episode(3) },
    ]);
    const request = async () =>
      Response.json({ feed, total_episodes: 0, episodes: [] });
    const options = {
      feedId: 1,
      query: "",
      filter: "unfinished" as const,
      limit: 2,
    };
    const head = await podcastFeedLocalResource(request, options).read(ctx);
    expect(head.data?.episodes).toEqual([]);
    expect(head.data?.hasMoreLocal).toBe(true);
    expect(head.complete).toBe(false);
    const search = podcastFeedLocalResource(request, {
      ...options,
      query: "Episode 1",
    });
    const preview = await search.read(ctx);
    expect(preview.data?.episodes.map(({ id }) => id)).toEqual([1]);
    expect(preview.complete).toBe(false);
    await search.synchronize(ctx);
    const confirmed = await search.read(ctx);
    expect(confirmed.data?.episodes).toEqual([]);
    expect(confirmed.complete).toBe(true);
  });

  it("keeps a newer feed rewind when an older episode batch arrives last", async () => {
    const ctx = await context();
    const feed = { id: 9, title: "Feed" };
    const item = {
      ...episode(42),
      position_seconds: 6,
      position_updated_at_ms: 2000,
      is_finished: false,
    };
    const resource = podcastFeedLocalResource(
      async () =>
        Response.json({
          feed,
          is_subscribed: true,
          total_episodes: 1,
          episodes: [item],
        }),
      { feedId: 9, query: "", filter: "all", limit: 50 },
    );
    await resource.synchronize(ctx);
    await ingestPodcastRecords(ctx, [
      {
        feed,
        episode: {
          ...item,
          position_seconds: 75,
          position_updated_at_ms: 1000,
        },
      },
    ]);
    expect((await resource.read(ctx)).data?.episodes[0].preview).toMatchObject({
      position_seconds: 6,
      position_updated_at_ms: 2000,
    });
  });

  it("retains fuller episode fields when a recent-play summary arrives", async () => {
    const ctx = await context();
    const feed = { id: 9, title: "Feed" };
    await ingestPodcastRecords(ctx, [
      {
        feed,
        episode: { ...episode(42), position_seconds: 19, is_finished: false },
      },
    ]);
    await ingestPodcastRecords(ctx, [
      { feed, episode: { id: 42, title: "Updated title" } },
    ]);
    const saved = await podcastFeedLocalResource(
      async () => {
        throw new Error("offline");
      },
      { feedId: 9, query: "", filter: "all", limit: 50 },
    ).read(ctx);
    expect(saved.data?.episodes[0]).toMatchObject({
      title: "Updated title",
      description: "Description 42",
      audio_url: "https://audio.test/42.mp3",
      detail: true,
      preview: { position_seconds: 19 },
    });
  });
  it("keeps source items and local pagination after a page failure", async () => {
    const ctx = await context();
    const request = async (url: string) => {
      const params = new URL(url, "https://backend.test").searchParams;
      const offset = Number(params.get("items_offset"));
      const limit = Number(params.get("items_limit"));
      return Response.json({
        sources: [
          {
            source_db_id: 1,
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Books",
            item_count: 180,
            has_more_items: offset + limit < 180,
            items: Array.from(
              { length: Math.min(limit, 180 - offset) },
              (_, index) => ({
                item_db_id: offset + index + 1,
                item_id: `book-${offset + index}`,
                title: `Book ${offset + index}`,
                item_type: "book",
                mode_capabilities: { reading: "native" },
              }),
            ),
          },
        ],
      });
    };
    for (let page = 0; page < 4; page++)
      await synchronizeLibraryPage(ctx, request, {
        sourceId: "builtin:reading:local",
        locale: "en-US",
      });
    const offline = async (): Promise<Response> => {
      throw new TypeError("offline");
    };
    const resource = libraryPageLocalResource(offline, {
      sourceId: "builtin:reading:local",
      locale: "zh-CN",
      limit: 200,
    });
    await expect(resource.synchronize(ctx)).rejects.toThrow();
    expect((await resource.read(ctx)).data?.source?.items).toHaveLength(180);
  });
  it("retains only canonical, matching-revision navigation targets", () => {
    const target = {
      path: "/reading",
      query: { book_id: "canonical-book" },
      canonical_source_id: "book-a",
      document_revision: "a".repeat(64),
    };
    const item = {
      item_db_id: 1,
      item_id: "book-a",
      title: "Book",
      item_type: "book",
      content_revision: "b".repeat(64),
      mode_capabilities: { reading: "native" },
      open_targets: { reading: target },
    };
    expect(projectSourceShelfItem(item).open_targets).toEqual({});
    expect(
      projectSourceShelfItem({
        ...item,
        content_revision: target.document_revision,
      }).open_targets?.reading,
    ).toEqual(target);
    expect(
      projectSourceOpenTarget(
        { ...target, path: "//foreign.test/reading" },
        "reading",
      ),
    ).toBeUndefined();
    expect(
      projectSourceOpenTarget(
        { ...target, query: { book_id: "book", access_token: "secret" } },
        "reading",
      ),
    ).toBeUndefined();
  });
});
