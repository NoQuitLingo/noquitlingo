import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  apiGet,
  apiPost,
  ApiError,
  getLocalPodcastClipAccess,
  type PodcastClipPreparation,
  type PodcastClipReceipt,
} from "@noquitlingo/api";
import { createCacheScope } from "../../clientCache/identity";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { createIndexedDbLocalDataStorage } from "../indexedDbStorage";
import { createSqliteLocalDataStorage } from "../sqliteStorage";
import { LocalDataRuntime } from "../runtime";
import type {
  LocalDataStorage,
  NewLocalOperation,
  PreparationRecipe,
} from "../contracts";
import { projectedRecord } from "../records";
import {
  createPodcastClipAudioOwner,
  type PodcastClipAudioStorage,
} from "./podcastClipAudio";
import { readPodcastTaskStates, registerPodcastClips } from "./podcastClips";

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
    .forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
});
const sha256 = async (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");
const bytes = new Uint8Array(32).fill(7),
  hash = createHash("sha256").update(bytes).digest("hex");
const basis = "sha256:" + "a".repeat(64),
  revision = "sha256:" + "b".repeat(64);
const scope = createCacheScope("https://clips.test", "a");
const clip = {
  id: 4,
  learning_language: "en" as const,
  transcript_revision: "captured-track",
  episode_id: 3,
  candidate_key: "clip",
  title: "Clip",
  start_seconds: 0,
  end_seconds: 10,
  duration_seconds: 10,
  transcript: "🎙 Short clip.",
  timed_spans: [{ text_start: 2, text_end: 7, start_ms: 150, end_ms: 700 }],
  reasons: ["manual_clip"],
  is_manual: true,
  status: "ready_new" as const,
  asset_id: 2,
  asset_sha256: hash,
  asset_url: "/api/podcast-review/assets/2",
};
const prepared: PodcastClipPreparation = {
  protocol_version: 1,
  queue_kind: "new",
  prepared_at: "2026-10-04T00:00:00Z",
  session_id: null,
  inventory: {
    new_count: 1,
    due_count: 0,
    pending_sync_count: 0,
    upload_failed_count: 0,
  },
  items: [
    {
      clip_id: clip.id,
      learning_language: "en",
      transcript_revision: "captured-track",
      basis,
      content_revision: revision,
      clip,
    },
  ],
};
function receipt(body: unknown): PodcastClipReceipt {
  const value = body as {
    operation_id: string;
    command: { type: "clip.start" | "clip.answer" };
  };
  return {
    protocol_version: 1,
    operation_id: value.operation_id,
    command_type: value.command.type,
    result: { session_id: 8 },
  };
}
for (const adapter of ["sqlite", "indexeddb"] as const)
  describe(`Podcast Clips on ${adapter}`, () => {
    async function fixture(
      now: () => number = Date.now,
      seedV3?: (storage: LocalDataStorage) => Promise<void>,
    ) {
      vi.stubGlobal("BroadcastChannel", undefined);
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      const sql =
        adapter === "sqlite" ? await createLocalSqliteFixture() : undefined;
      if (sql) cleanup.push(sql.close);
      const factory = new IDBFactory();
      if (seedV3 && !sql) {
        const open = factory.open.bind(factory);
        vi.spyOn(factory, "open").mockImplementationOnce((name) =>
          open(name, 3),
        );
      }
      let storage =
        sql?.storage ?? (await createIndexedDbLocalDataStorage(factory));
      if (seedV3) {
        await seedV3(storage);
        if (sql) await sql.driver.run("PRAGMA user_version = 3");
        storage = sql
          ? await createSqliteLocalDataStorage(sql.driver)
          : await createIndexedDbLocalDataStorage(factory);
      }
      const files = new Map<string, Uint8Array>();
      const audioStorage: PodcastClipAudioStorage = {
        sha256,
        files: {
          async read(key) {
            return files.get(key)?.slice() ?? null;
          },
          async write(key, bytes) {
            files.set(key, bytes.slice());
          },
          async remove(key) {
            files.delete(key);
          },
          async list(prefix) {
            return [...files.keys()].filter((key) => key.startsWith(prefix));
          },
          async open(key) {
            return files.has(key)
              ? { uri: `memory:${key}`, release() {} }
              : null;
          },
        },
      };
      const request = vi.fn(
        async (path: string) =>
          new Response(bytes.slice(), {
            headers: {
              "Content-Type": "audio/mp4",
              "Content-Length": String(bytes.length),
              "Cache-Control": "private, max-age=0",
              "X-NoQuitLingo-Local-Retention": "v1",
              "X-NoQuitLingo-Content-Key": `podcast-review-audio/${path.split("/").at(-1)}/v1`,
              "X-NoQuitLingo-Content-Revision": hash,
              ETag: `"${hash}"`,
            },
          }),
      );
      const recipes = new Map<string, PreparationRecipe>();
      async function runtime() {
        const value = new LocalDataRuntime(async () => storage, now);
        const register = value.registerRecipe.bind(value);
        vi.spyOn(value, "registerRecipe").mockImplementation((recipe) => {
          recipes.set(recipe.id, recipe);
          return register(recipe);
        });
        vi.spyOn(value, "wake").mockImplementation(() => undefined);
        value.setAvailable(false);
        value.setScope(scope);
        await value.context();
        cleanup.push(() => value.dispose());
        cleanup.push(registerPodcastClips(value, audioStorage, request));
        return value;
      }
      const first = await runtime(),
        context = await first.context();
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord("resource-snapshots", "clip:prepared:new", prepared),
          projectedRecord("resource-snapshots", "clip:prepared:due", {
            ...prepared,
            queue_kind: "due",
            items: [],
          }),
        ],
      });
      await createPodcastClipAudioOwner(audioStorage, request).prepare(
        context,
        clip,
      );
      request.mockClear();
      vi.mocked(apiGet).mockRejectedValue(new Error("offline"));
      return {
        first,
        storage,
        files,
        request,
        runtime,
        recipes,
        audioStorage,
        access: getLocalPodcastClipAccess()!,
      };
    }
    it("holds v3 Clip history and frozen evidence without claiming a new selection", async () => {
      const {
        learning_language: _language,
        transcript_revision: _revision,
        ...oldClip
      } = clip;
      const subject = { clip_id: clip.id, basis, content_revision: revision };
      const start = "11111111-1111-4111-8111-111111111111";
      const answer = "22222222-2222-4222-8222-222222222222";
      const prior = "33333333-3333-4333-8333-333333333333";
      const id = `local:${start}`;
      const completed = {
        selection: [subject],
        startOperation: start,
        head: answer,
        session: {
          id,
          queue_kind: "new",
          scope_key: "global",
          status: "completed",
          started_at: prepared.prepared_at,
          completed_at: prepared.prepared_at,
          current_position: 1,
          total_count: 1,
          items: [
            { id: clip.id, position: 0, status: "answered", clip: oldClip },
          ],
        },
      };
      const fact = {
        ...subject,
        operation: answer,
        session_id: id,
        answered_at: prepared.prepared_at,
      };
      const operations: NewLocalOperation[] = [
        {
          id: answer,
          collection: "review-sessions",
          entityId: id,
          command: "podcast-clip.evidence",
          basis,
          payload: {
            protocol_version: 1,
            command: {
              type: "clip.answer",
              session: start,
              subject,
              outcome: "understood",
              assistance: {},
            },
          },
        },
        {
          id: "44444444-4444-4444-8444-444444444444",
          collection: "resource-snapshots",
          entityId: "podcast-episode:3:replay",
          command: "podcast-clip.practice",
          basis: null,
          payload: {
            episodeId: 3,
            evidence: {
              session_key: "podcast-episode:3",
              evidence_key: "replay",
              kind: "repeated_replay",
              sentence_index: 0,
              occurrence_count: 3,
              metadata: {},
            },
          },
        },
      ];
      const { storage, first, access } = await fixture(
        Date.now,
        async (old) => {
          const generation = await old.admit(scope);
          await old.apply(scope, generation, {
            origin: "local",
            operation: operations[0],
            upserts: [
              projectedRecord("review-sessions", id, completed, {
                parent: "clip:sessions",
              }),
              projectedRecord(
                "review-sessions",
                `local:${prior}`,
                {
                  ...completed,
                  startOperation: prior,
                  head: null,
                  session: { ...completed.session, id: `local:${prior}` },
                },
                { parent: "clip:sessions" },
              ),
              projectedRecord(
                "resource-snapshots",
                "clip:active:new",
                { id },
                { parent: "clip:active" },
              ),
              projectedRecord("review-items", `clip:answer:${clip.id}`, fact),
            ],
          });
          await old.apply(scope, generation, {
            origin: "local",
            operation: operations[1],
          });
        },
      );
      expect(await storage.operations(scope, 10)).toEqual([]);
      // Exact duplicate admission only succeeds at the original sequence if
      // the held operation still exists with its original entity and payload.
      for (const [index, operation] of operations.entries()) {
        expect(
          await storage.apply(scope, await storage.generation(scope), {
            origin: "local",
            operation,
          }),
        ).toMatchObject({ sequence: index + 1 });
      }
      expect(await access.resume("new")).toBeNull();
      await expect(access.session(id)).rejects.toThrow("conflict");
      expect(
        await readPodcastTaskStates(await first.context(), [
          {
            key: "podcast_clip:4",
            kind: "podcast_clip",
            item_id: 4,
            queue_kind: "new",
          },
        ]),
      ).toEqual(new Set());
      const current = await access.start("new", 1);
      await access.answer(current.id, clip.id, {
        outcome: "still_unclear",
        assistance: {},
      });
      expect(
        (await storage.operations(scope, 10)).map((op) => op.entityId),
      ).toEqual([current.id, current.id]);
      const sessions = await storage.query(scope, {
        collection: "review-sessions",
        ids: [id, `local:${prior}`],
        limit: 2,
      });
      expect(sessions.records).toMatchObject([
        { id, value: completed, pendingOperation: answer },
        { id: `local:${prior}`, value: { head: null } },
      ]);
      const facts = await storage.query(scope, {
        collection: "review-items",
        limit: 10,
      });
      expect(facts.records.map((row) => row.value)).toContainEqual(fact);
    });
    it("restarts offline with the frozen timed Clip and does not invent scheduling facts", async () => {
      const fixtureValue = await fixture();
      const session = await fixtureValue.access.start("new", 20);
      fixtureValue.first.dispose();
      await fixtureValue.runtime();
      const access = getLocalPodcastClipAccess()!;
      const restored = await access.start("new", 20);
      expect(restored.id).toBe(session.id);
      expect(restored.items[0].clip).toMatchObject({
        transcript: clip.transcript,
        timed_spans: clip.timed_spans,
      });
      const answer = await access.answer(session.id, clip.id, {
        outcome: "understood",
        assistance: {},
      });
      expect(answer.status).toBe("saved-local");
      expect(answer.session.status).toBe("completed");
      expect(answer).not.toHaveProperty("rating");
      expect(answer).not.toHaveProperty("next_due_at");
      const operations = await fixtureValue.storage.operations(scope, 100);
      expect(operations).toHaveLength(2);
      expect(operations[1].payload).toMatchObject({
        command: {
          session: operations[0].id,
          subject: {
            learning_language: "en",
            transcript_revision: "captured-track",
            basis,
            content_revision: revision,
          },
        },
      });
      expect(fixtureValue.request).not.toHaveBeenCalled();
      expect(apiGet).not.toHaveBeenCalled();
    });
    it("does not let answered episode history hide new work while another episode remains pending", async () => {
      const { first, access } = await fixture();
      const context = await first.context();
      const second = { ...clip, id: 5, episode_id: 9, candidate_key: "second" };
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord("resource-snapshots", "clip:prepared:new", {
            ...prepared,
            items: [
              ...prepared.items,
              {
                clip_id: 5,
                learning_language: "en",
                transcript_revision: "captured-track",
                basis,
                content_revision: revision,
                clip: second,
              },
            ],
          }),
        ],
      });
      const global = await access.start("new", 20);
      await access.answer(global.id, clip.id, {
        outcome: "understood",
        assistance: {},
      });
      // Unconfirmed evidence must remain resumable even when its episode is done.
      expect((await access.resume("new", 3))?.id).toBe(global.id);
      vi.mocked(apiPost).mockImplementation(
        async (_path, body) =>
          ({
            ...receipt(body),
            result: { session_id: 8, transition_id: 19 },
          }) as never,
      );
      first.setAvailable(true);
      await first.flush();
      first.setAvailable(false);
      expect((await access.resume("new", 9))?.id).toBe(global.id);
      expect(await access.resume("new", 3)).toBeNull();
      const acknowledgement = await context.query({
        collection: "review-items",
        ids: [`review:accepted:podcast_clip:${clip.id}`],
        limit: 1,
      });
      expect(acknowledgement.records[0].value).toMatchObject({
        key: `podcast_clip:${clip.id}`,
        transition: 19,
      });
      expect(
        (await access.session(global.id)).items.map((item) => item.status),
      ).toEqual(["answered", "pending"]);
    });
    it("opens saved audio offline and defers missing bytes until the source is reachable", async () => {
      const { first, files, request, access } = await fixture();
      const saved = await access.audio(clip);
      saved.release();
      expect(request).not.toHaveBeenCalled();

      files.clear();
      await expect(access.audio(clip)).rejects.toThrow("missing");
      expect(request).not.toHaveBeenCalled();

      first.setAvailable(true);
      const repaired = await access.audio(clip);
      try {
        expect(repaired.uri).toMatch(/^memory:/);
        expect(request).toHaveBeenCalledTimes(1);
        expect(files.size).toBe(1);
      } finally {
        repaired.release();
        first.setAvailable(false);
      }
    });
    it("restores active and unacknowledged sessions after their saved queue is empty", async () => {
      const { first, access } = await fixture();
      const session = await access.start("new", 20);
      const context = await first.context();
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord("resource-snapshots", "clip:prepared:new", {
            ...prepared,
            items: [],
            inventory: { ...prepared.inventory, new_count: 0 },
          }),
        ],
      });
      expect((await access.resume("new"))?.id).toBe(session.id);
      expect(await access.inventory({ localOnly: true })).toMatchObject({
        new_count: 1,
        first_new_clip: { id: clip.id },
      });
      await access.answer(session.id, clip.id, {
        outcome: "understood",
        assistance: {},
      });
      expect((await access.resume("new"))?.status).toBe("completed");
      expect((await access.inventory({ localOnly: true })).new_count).toBe(0);
      await context.commit({
        origin: "remote",
        removals: [
          { collection: "resource-snapshots", id: "clip:prepared:new" },
          { collection: "resource-snapshots", id: "clip:prepared:due" },
        ],
      });
      expect((await access.inventory({ localOnly: true })).new_count).toBe(0);
      expect((await access.start("new", 20)).id).toBe(session.id);
    });
    it("revalidates denied preparation on Retry without dropping evidence or replay quarantine", async () => {
      const { first, access, storage } = await fixture();
      const session = await access.start("new", 20);
      const context = await first.context();
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord("resource-snapshots", "clip:admission:new", {
            restricted: true,
          }),
        ],
      });
      await expect(access.resume("new")).rejects.toThrow("restricted");
      await expect(access.retry("new")).rejects.toThrow("restricted");
      expect(apiGet).not.toHaveBeenCalled();
      vi.mocked(apiGet).mockResolvedValue(prepared);
      vi.mocked(apiPost).mockRejectedValue(new Error("offline"));
      first.setAvailable(true);
      await access.retry("new");
      first.setAvailable(false);
      expect((await access.resume("new"))?.id).toBe(session.id);
      expect(await storage.operations(scope, 100)).toHaveLength(1);
      vi.mocked(apiPost).mockRejectedValue(
        new ApiError(409, "podcast_clip_evidence_conflict"),
      );
      first.setAvailable(true);
      await first.flush();
      first.setAvailable(false);
      await access.retry("new");
      await expect(access.resume("new")).rejects.toThrow("conflict");
    });
    it("recovers confirmed scope ownership with a new start while retaining the rejected operation", async () => {
      const { first, access } = await fixture();
      const rejectedSession = await access.start("new", 20);
      const owner = { session_id: 19, queue_kind: "new", scope_key: "global" };
      vi.mocked(apiPost).mockRejectedValue(
        new ApiError(409, "scope conflict", undefined, {
          code: "podcast_review.scope_conflict",
          params: owner,
          retryable: false,
        }),
      );
      first.setAvailable(true);
      await first.flush();
      await expect(access.resume("new")).rejects.toMatchObject({
        code: "conflict",
        owner,
        canRecover: true,
      });
      const rejectedBody = vi.mocked(apiPost).mock.calls[0][1];
      vi.mocked(apiGet).mockResolvedValue({ ...prepared, session_id: 19 });
      vi.mocked(apiPost).mockImplementation(
        async (_path, body) => receipt(body) as never,
      );
      await access.retry("new");
      const recovered = (await access.resume("new"))!;
      expect(recovered.id).not.toBe(rejectedSession.id);
      expect(recovered.items.map((item) => item.clip.id)).toEqual([4]);
      await first.flush();
      first.setAvailable(false);
      const bodies = vi.mocked(apiPost).mock.calls.map((call) => call[1]);
      expect(bodies).toHaveLength(2);
      expect(bodies[0]).toEqual(rejectedBody);
      expect(bodies[1]).toMatchObject({
        command: { type: "clip.start", expected_session_id: 19 },
      });
      await expect(access.session(rejectedSession.id)).rejects.toMatchObject({
        owner,
      });
      const saved = await (
        await first.context()
      ).query({
        collection: "review-sessions",
        ids: [String(rejectedSession.id)],
        limit: 1,
      });
      expect(saved.records[0].value).toMatchObject({
        failure: "conflict",
        conflictOwner: owner,
        recoveredBy: recovered.id,
        startOperation: String(rejectedSession.id).slice(6),
        head: String(rejectedSession.id).slice(6),
      });
    });
    it("does not move saved offline answers onto a conflicting owner", async () => {
      const { first, access } = await fixture();
      const session = await access.start("new", 20);
      await access.answer(session.id, clip.id, {
        outcome: "understood",
        assistance: {},
      });
      vi.mocked(apiPost).mockRejectedValue(
        new ApiError(409, "scope conflict", undefined, {
          code: "podcast_review.scope_conflict",
          params: { session_id: 19, queue_kind: "new", scope_key: "global" },
          retryable: false,
        }),
      );
      first.setAvailable(true);
      await first.flush();
      await expect(access.retry("new")).rejects.toMatchObject({
        canRecover: false,
      });
      first.setAvailable(false);
      expect(apiGet).not.toHaveBeenCalled();
      expect(apiPost).toHaveBeenCalledTimes(1);
      const saved = await (
        await first.context()
      ).query({
        collection: "review-sessions",
        ids: [String(session.id)],
        limit: 1,
      });
      expect(saved.records[0].value).toMatchObject({
        failure: "conflict",
        session: { status: "completed", items: [{ status: "answered" }] },
      });
      expect(
        (saved.records[0].value as { recoveredBy?: string }).recoveredBy,
      ).toBeUndefined();
    });
    it("retries a lost reply with the same identity and fences account changes", async () => {
      let now = 0;
      const { first, storage, access } = await fixture(() => now);
      const session = await access.start("new", 20);
      await access.answer(session.id, clip.id, {
        outcome: "still_unclear",
        assistance: {},
      });
      vi.mocked(apiPost).mockRejectedValueOnce(
        new ApiError(503, "unavailable"),
      );
      first.setAvailable(true);
      await first.flush();
      first.setAvailable(false);
      expect(await storage.operations(scope, 100)).toHaveLength(2);
      vi.mocked(apiPost).mockImplementation(
        async (_path, body) => receipt(body) as never,
      );
      first.setAvailable(true);
      await first.flush();
      expect(apiPost).toHaveBeenCalledTimes(1);
      now = 3000; // Advance the injected clock, preserving exact retry identity.
      await first.flush();
      first.setAvailable(false);
      expect(vi.mocked(apiPost).mock.calls[0][1]).toEqual(
        vi.mocked(apiPost).mock.calls[1][1],
      );
      expect(await storage.operations(scope, 100)).toEqual([]);
      first.setScope(createCacheScope("https://clips.test", "b"));
      await first.context();
      await expect(access.session(session.id)).rejects.toThrow("missing");
      first.setScope(scope);
      await first.context();
      expect((await access.session(session.id)).status).toBe("completed");
    });
    it("preserves session evidence when replay conflicts and blocks its dependent answers", async () => {
      const { first, storage, access } = await fixture();
      const session = await access.start("new", 20);
      await access.answer(session.id, clip.id, {
        outcome: "understood",
        assistance: {},
      });
      vi.mocked(apiPost).mockRejectedValue(
        new ApiError(409, "podcast_clip_evidence_conflict"),
      );
      first.setAvailable(true);
      await first.flush();
      await first.flush();
      first.setAvailable(false);
      expect(apiPost).toHaveBeenCalledTimes(1);
      expect(await storage.operations(scope, 100)).toEqual([]);
      await expect(access.session(session.id)).rejects.toThrow("conflict");
      const rows = await (
        await first.context()
      ).query({
        collection: "review-sessions",
        ids: [String(session.id)],
        limit: 1,
      });
      expect(rows.records[0].value).toMatchObject({
        failure: "conflict",
        session: { status: "completed" },
      });
    });
    it("preserves a resumed server selection when earlier audio is prepared last", async () => {
      const { first, files, audioStorage, request, access, storage } =
        await fixture();
      const second = { ...clip, id: 5, asset_id: 3, candidate_key: "second" };
      const context = await first.context();
      await createPodcastClipAudioOwner(audioStorage, request).prepare(
        context,
        second,
      );
      for (const key of files.keys())
        if (key.includes("-2-")) files.delete(key);
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord("resource-snapshots", "clip:prepared:new", {
            ...prepared,
            session_id: 8,
            inventory: { ...prepared.inventory, new_count: 2 },
            items: [
              ...prepared.items,
              {
                clip_id: second.id,
                learning_language: "en",
                transcript_revision: "captured-track",
                basis,
                content_revision: revision,
                clip: second,
              },
            ],
          }),
        ],
      });
      vi.mocked(apiPost).mockRejectedValue(new Error("offline"));
      first.setAvailable(true);
      const session = await access.start("new", 1);
      first.setAvailable(false);
      await first.flush();
      expect(session.items.map((item) => item.clip.id)).toEqual([
        clip.id,
        second.id,
      ]);
      expect((await storage.operations(scope, 100))[0].payload).toMatchObject({
        command: {
          expected_session_id: 8,
          selection: [{ clip_id: clip.id }, { clip_id: second.id }],
        },
      });
    });
    it("does not shrink a server session when any pending Clip audio is unavailable", async () => {
      const { first, access, storage, request } = await fixture();
      const second = { ...clip, id: 5, asset_id: 3, candidate_key: "second" };
      await (
        await first.context()
      ).commit({
        origin: "remote",
        upserts: [
          projectedRecord("resource-snapshots", "clip:prepared:new", {
            ...prepared,
            session_id: 8,
            inventory: { ...prepared.inventory, new_count: 2 },
            items: [
              ...prepared.items,
              {
                clip_id: second.id,
                learning_language: "en",
                transcript_revision: "captured-track",
                basis,
                content_revision: revision,
                clip: second,
              },
            ],
          }),
        ],
      });
      await expect(access.start("new", 1)).rejects.toThrow("missing");
      expect(await access.resume("new")).toBeNull();
      expect(await storage.operations(scope, 100)).toEqual([]);
      expect(request).not.toHaveBeenCalled();
    });
    it("retains audio backoff across restart and prepares later Clips before retrying", async () => {
      const { first, files, request, runtime, recipes } = await fixture();
      const now = vi.spyOn(Date, "now").mockReturnValue(1_800_000_000_000);
      const second = { ...clip, id: 5, asset_id: 3, candidate_key: "second" };
      const context = await first.context();
      files.clear();
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord("resource-snapshots", "clip:prepared:new", {
            ...prepared,
            inventory: { ...prepared.inventory, new_count: 2 },
            items: [
              ...prepared.items,
              {
                clip_id: second.id,
                learning_language: "en",
                transcript_revision: "captured-track",
                basis,
                content_revision: revision,
                clip: second,
              },
            ],
          }),
        ],
      });
      request.mockRejectedValueOnce(new ApiError(503, "unavailable"));
      expect(await recipes.get("clip:audio:new")!.run(context)).toBe(true);
      const checkpointId = `clip:prepare-audio:${clip.id}:${hash}`;
      const failed = await context.checkpoint(checkpointId);
      expect(failed).toMatchObject({
        coverage: "partial",
        cursor: { failures: 1, retryAt: Date.now() + 4000 },
      });
      first.dispose();

      const restarted = await runtime();
      const restored = await restarted.context();
      expect(await recipes.get("clip:audio:new")!.run(restored)).toBe(true);
      expect(request.mock.calls.map(([path]) => path)).toEqual([
        "/api/podcast-review/assets/2",
        "/api/podcast-review/assets/3",
      ]);
      expect(await restored.checkpoint(checkpointId)).toEqual(failed);
      expect(await recipes.get("clip:audio:new")!.run(restored)).toBe(false);
      expect(request).toHaveBeenCalledTimes(2);

      now.mockReturnValue(Date.now() + 4001);
      expect(await recipes.get("clip:audio:new")!.run(restored)).toBe(true);
      expect(request.mock.calls.map(([path]) => path)).toEqual([
        "/api/podcast-review/assets/2",
        "/api/podcast-review/assets/3",
        "/api/podcast-review/assets/2",
      ]);
      expect(await restored.checkpoint(checkpointId)).toMatchObject({
        coverage: "complete",
        cursor: { failures: 0, retryAt: 0 },
      });
    });
    it("does not overwrite a newer answer when an older start reply arrives", async () => {
      const { first, storage, access } = await fixture();
      const session = await access.start("new", 20);
      let reply!: (value: PodcastClipReceipt) => void;
      let entered!: () => void;
      const sent = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let startBody: unknown;
      vi.mocked(apiPost).mockImplementationOnce(async (_path, body) => {
        startBody = body;
        entered();
        return new Promise((resolve) => {
          reply = resolve as typeof reply;
        });
      });
      first.setAvailable(true);
      const flush = first.flush();
      await sent;
      await access.answer(session.id, clip.id, {
        outcome: "understood",
        assistance: {},
      });
      reply(receipt(startBody));
      await flush;
      first.setAvailable(false);
      expect((await access.session(session.id)).status).toBe("completed");
      const operations = await storage.operations(scope, 100);
      expect(operations).toHaveLength(1);
      expect(operations[0].payload).toMatchObject({
        command: { type: "clip.answer" },
      });
    });
    it("rejects an old epoch's reply after account A to B to A", async () => {
      const { first, storage, access } = await fixture();
      const session = await access.start("new", 20);
      let reply!: (value: PodcastClipReceipt) => void;
      let entered!: () => void;
      const sent = new Promise<void>((resolve) => {
        entered = resolve;
      });
      let startBody: unknown;
      vi.mocked(apiPost).mockImplementationOnce(async (_path, body) => {
        startBody = body;
        entered();
        return new Promise((resolve) => {
          reply = resolve as typeof reply;
        });
      });
      first.setAvailable(true);
      const flush = first.flush();
      await sent;
      first.setAvailable(false);
      first.setScope(createCacheScope("https://clips.test", "b"));
      await first.context();
      first.setScope(scope);
      await first.context();
      reply(receipt(startBody));
      await flush;
      expect(await storage.operations(scope, 100)).toHaveLength(1);
      expect((await access.session(session.id)).status).toBe("active");
    });
    it("withdraws a denied preparation without discarding saved answers", async () => {
      const { first, access, storage } = await fixture();
      const session = await access.start("new", 20);
      await access.answer(session.id, clip.id, {
        outcome: "understood",
        assistance: {},
      });
      vi.mocked(apiGet).mockRejectedValue(new ApiError(403, "restricted"));
      vi.mocked(apiPost).mockRejectedValue(new Error("offline"));
      let withdraw!: () => void;
      const denied = new Promise<void>((resolve) => {
        withdraw = resolve;
      });
      const unsubscribe = access.subscribe(() => {
        void access.session(session.id).catch((error) => {
          if (error?.code === "restricted") withdraw();
        });
      });
      first.setAvailable(true);
      await expect(access.inventory()).rejects.toMatchObject({
        code: "restricted",
      });
      await denied;
      first.setAvailable(false);
      unsubscribe();
      await expect(access.session(session.id)).rejects.toThrow("restricted");
      const rows = await storage.query(scope, {
        collection: "review-sessions",
        ids: [String(session.id)],
        limit: 1,
      });
      expect(rows.records[0].value).toMatchObject({
        session: { status: "completed" },
      });
      expect(await storage.operations(scope, 100)).toHaveLength(2);
    });
    it.each(["no-store", "wrong-hash", "short-body"] as const)(
      "rejects %s audio without publishing readiness",
      async (invalid) => {
        const { first, files, audioStorage, request } = await fixture();
        files.clear();
        request.mockImplementation(
          async () =>
            new Response(
              invalid === "wrong-hash"
                ? new Uint8Array(bytes.length)
                : bytes.slice(),
              {
                headers: {
                  "Content-Type": "audio/mp4",
                  "Content-Length": String(
                    bytes.length + (invalid === "short-body" ? 1 : 0),
                  ),
                  "Cache-Control":
                    invalid === "no-store"
                      ? "private, no-store"
                      : "private, max-age=0",
                  "X-NoQuitLingo-Local-Retention": "v1",
                  "X-NoQuitLingo-Content-Key": "podcast-review-audio/2/v1",
                  "X-NoQuitLingo-Content-Revision": hash,
                  ETag: `"${hash}"`,
                },
              },
            ),
        );
        const owner = createPodcastClipAudioOwner(audioStorage, request),
          context = await first.context();
        await expect(owner.prepare(context, clip)).rejects.toThrow(
          invalid === "no-store" ? "invalid-response" : "invalid-data",
        );
        expect(await owner.ready(context, clip)).toBe(false);
        expect(files.size).toBe(0);
      },
    );
    it("pins selected audio until the session transaction commits under file-budget eviction", async () => {
      const { first, storage, access, files } = await fixture();
      const context = await first.context();
      const prefix = `${await sha256(new TextEncoder().encode(scope))}-`;
      const rows = Array.from({ length: 256 }, (_, index) => {
        const assetId = index + 2,
          key = `${prefix}${assetId}-${hash}.m4a`;
        files.set(key, bytes.slice());
        return projectedRecord(
          "resource-snapshots",
          `clip:audio:${assetId}:${hash}`,
          {
            key,
            bytes: bytes.length,
            mime: "audio/mp4",
            retention: {
              kind: "revision",
              key: `podcast-review-audio/${assetId}/v1`,
              revision: hash,
              etag: `"${hash}"`,
            },
          },
          {
            parent: "clip:audio",
            order: String(index).padStart(5, "0"),
            revision: hash,
          },
        );
      });
      await context.commit({ origin: "remote", upserts: rows.slice(0, 200) });
      await context.commit({ origin: "remote", upserts: rows.slice(200) });
      const apply = storage.apply.bind(storage);
      let entered!: () => void, release!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.spyOn(storage, "apply").mockImplementation(
        async (scope, generation, batch) => {
          if (batch.operation?.command === "podcast-clip.evidence") {
            entered();
            await held;
          }
          return apply(scope, generation, batch);
        },
      );
      const start = access.start("new", 20);
      await started;
      first.setAvailable(true);
      let acquired: Awaited<ReturnType<typeof access.audio>> | undefined;
      try {
        acquired = await access.audio({ asset_id: 300, asset_sha256: hash });
        expect(files.has(`${prefix}2-${hash}.m4a`)).toBe(true);
        expect(files.has(`${prefix}3-${hash}.m4a`)).toBe(false);
        expect(files.size).toBe(256);
      } finally {
        acquired?.release();
        first.setAvailable(false);
        release();
      }
      expect((await start).items[0].clip.id).toBe(clip.id);
    });
    it("fences an answer whose stale read races a replay conflict", async () => {
      const { first, storage, access } = await fixture();
      const session = await access.start("new", 20);
      const apply = storage.apply.bind(storage);
      let entered!: () => void, release!: () => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      const held = new Promise<void>((resolve) => {
        release = resolve;
      });
      vi.spyOn(storage, "apply").mockImplementation(
        async (scope, generation, batch) => {
          if (
            (
              batch.operation?.payload as
                { command?: { type?: string } } | undefined
            )?.command?.type === "clip.answer"
          ) {
            entered();
            await held;
          }
          return apply(scope, generation, batch);
        },
      );
      const answer = access.answer(session.id, clip.id, {
        outcome: "understood",
        assistance: {},
      });
      const rejected = expect(answer).rejects.toThrow("conflict");
      await started;
      vi.mocked(apiPost).mockRejectedValue(
        new ApiError(409, "podcast_clip_evidence_conflict"),
      );
      first.setAvailable(true);
      await first.flush();
      first.setAvailable(false);
      release();
      await rejected;
      await expect(access.session(session.id)).rejects.toThrow("conflict");
      const rows = await storage.query(scope, {
        collection: "review-sessions",
        ids: [String(session.id)],
        limit: 1,
      });
      expect(rows.records[0].value).toMatchObject({
        failure: "conflict",
        session: { status: "active" },
      });
    });
    it("does not publish a session when its transaction fails", async () => {
      const { storage, access } = await fixture();
      vi.spyOn(storage, "apply").mockRejectedValueOnce(
        new Error("disk unavailable"),
      );
      await expect(access.start("new", 20)).rejects.toThrow("disk unavailable");
      expect(await storage.operations(scope, 100)).toEqual([]);
      expect(
        (
          await storage.query(scope, {
            collection: "review-sessions",
            limit: 100,
          })
        ).records,
      ).toEqual([]);
    });
    it("requires verified bytes and keeps local disk failures visible", async () => {
      const { first, files, request, audioStorage, storage, access } =
        await fixture();
      files.forEach((data, key) => files.set(key, data.fill(0)));
      const owner = createPodcastClipAudioOwner(audioStorage, request);
      expect(await owner.ready(await first.context(), clip)).toBe(false);
      request.mockRejectedValue(new Error("offline"));
      await expect(access.start("new", 20)).rejects.toThrow("missing");
      files.forEach((_data, key) => files.set(key, bytes.slice()));
      vi.spyOn(storage, "apply").mockRejectedValueOnce(
        new Error("disk unavailable"),
      );
      await expect(access.start("new", 20)).rejects.toThrow("disk unavailable");
      expect(await storage.operations(scope, 100)).toEqual([]);
    });
  });
