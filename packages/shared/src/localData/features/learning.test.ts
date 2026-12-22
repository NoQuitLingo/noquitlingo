import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  apiGet,
  apiPost,
  ApiError,
  authService,
  getLocalLearningAccess,
  type ReadingTargetPrepared,
  type LearningReceipt,
} from "@noquitlingo/api";
import { createCacheScope } from "../../clientCache/identity";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { createIndexedDbLocalDataStorage } from "../indexedDbStorage";
import { LocalDataRuntime } from "../runtime";
import type { PreparationRecipe } from "../contracts";
import { projectedRecord } from "../records";
import { localInputDigest } from "../identity";
import {
  learningQueueResource,
  learningSubjectResource,
  registerLearning,
} from "./learning";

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
const basis = "sha256:" + "a".repeat(64),
  revision = "revision-1";
const version = {
  learning_language: "en" as const,
  content_revision: revision,
  basis,
};
const scopeA = createCacheScope("https://learning.test", "a");
const targetId = "00000000-0000-4000-8000-000000000001";
const attemptId = "10000000-0000-4000-8000-000000000001";
const eventId = "20000000-0000-4000-8000-000000000001";
const targetData: ReadingTargetPrepared = {
  target: {
    learning_language: "en",
    id: targetId,
    source_id: "plain_text:text:0",
    source_type: "plain_text",
    sentence_index: 1,
    sentence_text: "A difficult sentence.",
    kind: "sentence",
    text: "A difficult sentence.",
  },
  cycle: 0,
  eligible: true,
  attempt: null,
};
// Historical numeric snapshots are retained read data, never current admission.
const snapshot = (
  domain:
    "sentence" | "reading" | "podcast" | "reading-target" = "reading-target",
) => ({
  protocol_version: 3,
  learning_language: "en",
  domain,
  target: domain === "reading-target" ? targetId : "1",
  content_revision: revision,
  basis,
  data:
    domain === "reading-target"
      ? targetData
      : {
          eligible: true,
          sentence_total: 4,
          item: {
            id: 1,
            unit_source_id: "plain_text:text:0",
            sentence_text: "A difficult sentence.",
          },
          signals: [],
          highlight_sentence_indexes: [1],
          session_id: null,
        },
});
function receipt(body: unknown): LearningReceipt {
  const request = body as {
    operation_id: string;
    domain: "reading-target";
    target: string;
    command: {
      type: "target.start" | "target.help";
      attempt_id: string;
      kind?: string;
    };
  };
  return {
    protocol_version: 3,
    learning_language: "en",
    operation_id: request.operation_id,
    domain: request.domain,
    target: request.target,
    command_type: request.command.type,
    content_revision: revision,
    basis: "sha256:" + "b".repeat(64),
    result: {
      attempt_id: request.command.attempt_id,
      evidence_count: request.command.type === "target.start" ? 0 : 1,
      strongest_help: request.command.kind ?? "none",
    },
  };
}

for (const adapter of ["sqlite", "indexeddb"] as const)
  describe(`learning evidence on ${adapter}`, () => {
    async function fixture(
      domain:
        | "sentence"
        | "reading"
        | "podcast"
        | "reading-target" = "reading-target",
      now: () => number = Date.now,
    ) {
      vi.stubGlobal("BroadcastChannel", undefined);
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      const sql =
        adapter === "sqlite" ? await createLocalSqliteFixture() : undefined;
      if (sql) cleanup.push(sql.close);
      const storage =
        sql?.storage ??
        (await createIndexedDbLocalDataStorage(new IDBFactory()));
      const runtime = new LocalDataRuntime(async () => storage, now);
      runtime.setAvailable(false);
      runtime.setScope(scopeA);
      await runtime.context();
      cleanup.push(() => runtime.dispose());
      vi.spyOn(authService, "captureLocalAdmissionGuard").mockReturnValue(
        () => true,
      );
      cleanup.push(registerLearning(runtime));
      vi.mocked(apiGet).mockResolvedValue(snapshot(domain));
      const context = await runtime.context();
      if (domain === "sentence" || domain === "reading") {
        const retained = snapshot(domain);
        await context.commit({
          origin: "remote",
          upserts: [
            projectedRecord(
              "review-items",
              `${domain}:${localInputDigest("1")}`,
              {
                snapshot: retained,
                data: retained.data,
                head: null,
                preparedAt: 1,
              },
            ),
          ],
        });
      } else {
        await learningSubjectResource(
          domain,
          domain === "reading-target" ? targetId : "1",
        ).synchronize(context);
      }
      return { runtime, storage, access: getLocalLearningAccess()! };
    }
    it.each(["sentence", "reading"] as const)(
      "restores a full %s window in two queries without changing order or evidence filtering",
      async (domain) => {
        const { runtime } = await fixture(domain);
        const context = await runtime.context();
        const ids = Array.from({ length: 100 }, (_, i) => 100 - i);
        ids[ids.indexOf(10)] = 9; // Duplicate selections keep their original order.
        await context.commit({
          origin: "remote",
          upserts: [
            projectedRecord(
              "resource-snapshots",
              `learning:queue:${domain}:due`,
              {
                items: ids.map((id) => ({ id })),
                count: 100,
                due_count: 101,
                total_count: 999,
              },
            ),
            ...Array.from({ length: 100 }, (_, i) => i + 1)
              .filter((id) => id !== 7)
              .map((id) =>
                projectedRecord(
                  "review-items",
                  `${domain}:${localInputDigest(String(id))}`,
                  {
                    snapshot: { ...snapshot(domain), target: String(id) },
                    data: {
                      eligible: id !== 4,
                      item: { id: -1, title: `Item ${id}` },
                    },
                    head: null,
                    preparedAt: 1,
                    ...(id === 2 ? { completed: true } : {}),
                    ...(id === 3 ? { action: "easy" } : {}),
                    ...(id === 5 ? { failure: "conflict" } : {}),
                    ...(id === 6 ? { failure: "restricted" } : {}),
                  },
                ),
              ),
          ],
        });
        const query = vi.fn(context.query);
        const result = await learningQueueResource(domain).read({
          ...context,
          query,
        });
        expect(query).toHaveBeenCalledTimes(2);
        expect(query.mock.calls[1][0]).toMatchObject({
          collection: "review-items",
          limit: 200,
        });
        expect(query.mock.calls[1][0].ids).toHaveLength(100);
        expect(result.data?.items.map((item) => item.id)).toEqual(
          ids.filter((id) => id < 2 || id > 7),
        );
        expect(result.data?.items[0].learning_version).toEqual(version);
        expect(result).toMatchObject({
          complete: false,
          data: {
            count: 97,
            due_count: 98,
            total_count: 999,
            preparation: { window: 100, ready: 94, missing: 1, conflicts: 2 },
          },
        });
        const emptyContext = await runtime.context();
        await emptyContext.commit({
          origin: "remote",
          upserts: [
            projectedRecord(
              "resource-snapshots",
              `learning:queue:${domain}:due`,
              { items: [], count: 0 },
            ),
          ],
        });
        query.mockClear();
        expect(
          await learningQueueResource(domain).read({ ...emptyContext, query }),
        ).toMatchObject({ complete: true, data: { items: [], count: 0 } });
        expect(query).toHaveBeenCalledTimes(1);
      },
    );
    it("restores not-due historical sentences for read-only random browsing", async () => {
      const { runtime, storage, access } = await fixture("sentence");
      const context = await runtime.context();
      const retained = snapshot("sentence");
      retained.data.eligible = false;
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord("review-items", `sentence:${localInputDigest("1")}`, {
            snapshot: retained,
            data: retained.data,
            head: null,
            preparedAt: 1,
          }),
        ],
      });
      await context.commit({
        origin: "remote",
        upserts: ["due", "random"].map((mode) =>
          projectedRecord(
            "resource-snapshots",
            `learning:queue:sentence:${mode}`,
            { items: [{ id: 1 }], count: 1 },
          ),
        ),
      });

      const due = await access.read<{ items: unknown[]; count: number }>({
        type: "sentence.queue",
        limit: 20,
        random: false,
      });
      expect(due).toMatchObject({ items: [], count: 0 });
      const practice = await access.read<{
        items: Array<{ id: number; learning_version: typeof version }>;
        count: number;
      }>({ type: "sentence.queue", limit: 20, random: true });
      expect(practice.items.map((item) => item.id)).toEqual([1]);
      expect(practice.count).toBe(1);
      expect(practice.items[0].learning_version).toEqual(version);
      expect(await storage.operations(scopeA, 100)).toEqual([]);
    });
    it("keeps a lost response retry and chains subsequent target help to the original start", async () => {
      let now = 0;
      const { runtime, storage, access } = await fixture(
        "reading-target",
        () => now,
      );
      const answer = await access.save(
        "reading-target",
        targetId,
        { type: "target.start", attempt_id: attemptId },
        version,
      );
      vi.mocked(apiPost).mockRejectedValueOnce(
        new ApiError(503, "unavailable"),
      );
      runtime.setAvailable(true);
      await runtime.flush();
      runtime.setAvailable(false);
      const correction = await access.save(
        "reading-target",
        targetId,
        {
          type: "target.help",
          attempt_id: attemptId,
          event_id: eventId,
          kind: "hint",
        },
        version,
      );
      expect(correction.target_attempt?.evidence_count).toBe(1);
      const operations = await storage.operations(scopeA, 100);
      expect(operations).toHaveLength(2);
      expect(operations[1].basis).toBe(`after:${answer.operation_id}`);
      vi.mocked(apiPost).mockImplementation(
        async (_path, body) => receipt(body) as never,
      );
      runtime.setAvailable(true);
      await runtime.flush();
      expect(apiPost).toHaveBeenCalledTimes(1);
      now = 3000; // Beyond the first cooldown's maximum jitter, not a real sleep.
      await runtime.flush();
      runtime.setAvailable(false);
      expect(vi.mocked(apiPost).mock.calls[0][1]).toEqual(
        vi.mocked(apiPost).mock.calls[1][1],
      );
      expect(await storage.operations(scopeA, 100)).toEqual([]);
      const saved = await learningSubjectResource(
        "reading-target",
        targetId,
      ).read(await runtime.context());
      expect(saved.data).toMatchObject({
        data: {
          attempt: { id: attemptId, evidence_count: 1, strongest_help: "hint" },
        },
        acknowledgedEvidenceCount: 1,
        head: null,
      });
    });
    it("opens a later prepared candidate after an answered item and an unavailable item", async () => {
      const { runtime, access } = await fixture("podcast");
      const started = await access.save(
        "podcast",
        "1",
        { type: "podcast.start" },
        version,
      );
      await access.save(
        "podcast",
        "1",
        { type: "podcast.complete", session: started.operation_id },
        version,
      );
      vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
      vi.mocked(apiGet).mockImplementation(async (path) => {
        if (path === "/api/content-review/podcast/queue?limit=100")
          return {
            items: [{ id: 1 }, { id: 2 }, { id: 3 }],
            count: 3,
          } as never;
        if (path.endsWith("/podcast/2"))
          throw new ApiError(404, "learning_item_unavailable");
        if (path.endsWith("/podcast/3"))
          return {
            ...snapshot("podcast"),
            target: "3",
            data: { ...snapshot("podcast").data, item: { id: 3 } },
          } as never;
        throw new Error(`Unexpected read: ${path}`);
      });
      runtime.setAvailable(true);
      const value = await access.read<{
        items: Array<{ id: number }>;
        preparation: unknown;
      }>({ type: "podcast.queue", limit: 20 });
      runtime.setAvailable(false);
      expect(value.items.map((item) => item.id)).toEqual([3]);
      expect(value.preparation).toEqual({
        window: 3,
        ready: 1,
        missing: 1,
        conflicts: 0,
      });
      expect(
        vi
          .mocked(apiGet)
          .mock.calls.filter(([path]) => path.endsWith("/podcast/2")),
      ).toHaveLength(1);
    });
    it("retains per-target preparation backoff across restart while preparing later items", async () => {
      const { runtime, storage } = await fixture("podcast");
      await (
        await runtime.context()
      ).commit({
        origin: "remote",
        upserts: [
          projectedRecord("resource-snapshots", "learning:queue:podcast:due", {
            items: [{ id: 2 }, { id: 3 }],
          }),
        ],
      });
      runtime.dispose();
      async function restart() {
        const next = new LocalDataRuntime(async () => storage);
        vi.spyOn(next, "wake").mockImplementation(() => undefined);
        next.setAvailable(false);
        next.setScope(scopeA);
        await next.context();
        const recipes: PreparationRecipe[] = [];
        const register = next.registerRecipe.bind(next);
        vi.spyOn(next, "registerRecipe").mockImplementation((recipe) => {
          recipes.push(recipe);
          return register(recipe);
        });
        cleanup.push(() => next.dispose());
        cleanup.push(registerLearning(next));
        next.setAvailable(true);
        return {
          next,
          recipe: recipes.find(
            (recipe) => recipe.id === "learning:prepare:podcast",
          )!,
        };
      }
      vi.mocked(apiGet).mockImplementation(async (path) => {
        if (path.endsWith("/podcast/2")) throw new ApiError(503, "unavailable");
        return {
          ...snapshot("podcast"),
          target: "3",
          data: { ...snapshot("podcast").data, item: { id: 3 } },
        } as never;
      });
      const first = await restart();
      await first.recipe.run(await first.next.context());
      first.next.dispose();
      const second = await restart();
      await second.recipe.run(await second.next.context());
      expect(
        (
          await learningSubjectResource("podcast", "3").read(
            await second.next.context(),
          )
        ).data,
      ).toBeDefined();
      expect(
        vi
          .mocked(apiGet)
          .mock.calls.filter(([path]) => path.endsWith("/podcast/2")),
      ).toHaveLength(1);
    });
    it("allows explicit refresh to retry transient preparation immediately while ordinary reads retain backoff", async () => {
      const { runtime, access } = await fixture("podcast");
      vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
      let ready = false;
      vi.mocked(apiGet).mockImplementation(async (path) => {
        if (path === "/api/content-review/podcast/queue?limit=100")
          return { items: [{ id: 2 }], count: 1 } as never;
        if (path.endsWith("/podcast/2")) {
          if (!ready) throw new ApiError(503, "unavailable");
          return {
            ...snapshot("podcast"),
            target: "2",
            data: { ...snapshot("podcast").data, item: { id: 2 } },
          } as never;
        }
        throw new Error(`Unexpected read: ${path}`);
      });
      runtime.setAvailable(true);
      await expect(
        access.read({ type: "podcast.queue", limit: 20 }),
      ).rejects.toThrow("missing");
      expect(
        vi
          .mocked(apiGet)
          .mock.calls.filter(([path]) => path.endsWith("/podcast/2")),
      ).toHaveLength(1);
      ready = true;
      await expect(
        access.read({ type: "podcast.queue", limit: 20 }),
      ).rejects.toThrow("missing");
      expect(
        vi
          .mocked(apiGet)
          .mock.calls.filter(([path]) => path.endsWith("/podcast/2")),
      ).toHaveLength(1);
      const queue = await access.read<{ items: Array<{ id: number }> }>({
        type: "podcast.queue",
        limit: 20,
        refresh: true,
      });
      expect(queue.items.map((item) => item.id)).toEqual([2]);
      expect(
        vi
          .mocked(apiGet)
          .mock.calls.filter(([path]) => path.endsWith("/podcast/2")),
      ).toHaveLength(2);
      runtime.setAvailable(false);
    });
    it("reacquires a newly due item on explicit refresh without replacing pending evidence", async () => {
      const { runtime, storage, access } = await fixture("podcast");
      vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
      vi.mocked(apiGet).mockResolvedValueOnce({
        ...snapshot("podcast"),
        data: { ...snapshot("podcast").data, eligible: false },
      });
      await learningSubjectResource("podcast", "1").synchronize(
        await runtime.context(),
      );
      await (
        await runtime.context()
      ).commit({
        origin: "remote",
        upserts: [
          projectedRecord("resource-snapshots", "learning:queue:podcast:due", {
            items: [{ id: 1 }],
            count: 1,
          }),
        ],
      });
      expect(
        (
          await access.read<{ items: unknown[] }>({
            type: "podcast.queue",
            limit: 20,
          })
        ).items,
      ).toEqual([]);
      vi.mocked(apiGet).mockImplementation(async (path) =>
        path === "/api/content-review/podcast/queue?limit=100"
          ? ({ items: [{ id: 1 }], count: 1 } as never)
          : (snapshot("podcast") as never),
      );
      runtime.setAvailable(true);
      const queue = await access.read<{ items: Array<{ id: number }> }>({
        type: "podcast.queue",
        limit: 20,
        refresh: true,
      });
      expect(queue.items.map((item) => item.id)).toEqual([1]);
      runtime.setAvailable(false);
      const answer = await access.save(
        "podcast",
        "1",
        { type: "podcast.start" },
        version,
      );
      vi.mocked(apiGet).mockClear();
      runtime.setAvailable(true);
      await access.read({
        type: "podcast.queue",
        limit: 20,
        refresh: true,
      });
      runtime.setAvailable(false);
      expect(
        vi
          .mocked(apiGet)
          .mock.calls.filter(([path]) => path.endsWith("/podcast/1")),
      ).toHaveLength(0);
      expect(
        (await storage.operations(scopeA, 100)).map(
          (operation) => operation.id,
        ),
      ).toEqual([answer.operation_id]);
    });
    it("returns a partial local window without waiting for missing subjects", async () => {
      const { runtime, access } = await fixture("podcast");
      await (
        await runtime.context()
      ).commit({
        origin: "remote",
        upserts: [
          projectedRecord("resource-snapshots", "learning:queue:podcast:due", {
            items: [{ id: 2 }, { id: 1 }],
          }),
        ],
      });
      vi.mocked(apiGet).mockClear();
      const value = await access.read<{
        items: Array<{ id: number }>;
        preparation: unknown;
      }>({ type: "podcast.queue", limit: 20 });
      expect(value.items.map((item) => item.id)).toEqual([1]);
      expect(value.preparation).toEqual({
        window: 2,
        ready: 1,
        missing: 1,
        conflicts: 0,
      });
      expect(apiGet).not.toHaveBeenCalled();
    });
    it.each(["ready", "stale", "invalidated", "retired", "failed"])(
      "binds an early reading lookup to its original preparation: %s",
      async (outcome) => {
        const { runtime, storage, access } = await fixture();
        const target = "plain_text:sample:0";
        const lookup = {
          type: "reading.lookup" as const,
          value: {
            word: "sample",
            item_type: "word" as const,
            learning_language: "en" as const,
            source_type: "plain_text" as const,
            source_id: target,
            sentence_index: 0,
            context_sentence: "A sample.",
          },
        };
        let release!: () => void;
        const held = new Promise<void>((resolve) => {
          release = resolve;
        });
        vi.mocked(apiGet)
          .mockClear()
          .mockImplementationOnce(async () => {
            await held;
            if (outcome === "failed") throw new TypeError("offline");
            return {
              ...snapshot("podcast"),
              domain: "study",
              target,
              content_revision: outcome === "stale" ? "changed" : revision,
              data: { sentence_total: 1, source_type: "plain_text" },
            };
          });
        vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
        runtime.setAvailable(true);
        const resource = learningSubjectResource("study", target);
        const preparing = runtime.synchronize(resource);
        await vi.waitFor(() => expect(apiGet).toHaveBeenCalledOnce());
        const read = vi.spyOn(storage, "query");
        const saving = access.save("study", target, lookup, {
          learning_language: "en",
          content_revision: revision,
        });
        const result = Promise.allSettled([preparing, saving]);
        try {
          await vi.waitFor(() => expect(read).toHaveBeenCalled());
          if (outcome === "invalidated")
            runtime.requestResourceRefresh(resource);
          if (outcome === "retired") {
            runtime.setScope(createCacheScope("https://learning.test", "b"));
            runtime.setScope(scopeA);
            await runtime.context();
          }
          runtime.setAvailable(false);
        } finally {
          release();
        }
        const [, saved] = await result;
        expect(apiGet).toHaveBeenCalledOnce();
        const operations = await storage.operations(scopeA, 5);
        if (outcome !== "ready") {
          expect(saved.status).toBe("rejected");
          expect(operations).toEqual([]);
          return;
        }
        expect(saved.status).toBe("fulfilled");
        expect(operations).toHaveLength(1);
        expect(operations[0].payload).toMatchObject({
          content_revision: revision,
          command: lookup,
        });
      },
    );
    it("freezes the reading lookup and verifies the echoed language and lexical identity before retiring it", async () => {
      let now = 0;
      const { runtime, storage, access } = await fixture(
        "reading-target",
        () => now,
      );
      const target = "plain_text:sample:0";
      const prepared = learningSubjectResource("study", target, "en");
      const context = await runtime.context();
      const study = {
        ...snapshot("podcast"),
        domain: "study",
        target,
        data: { sentence_total: 2, source_type: "plain_text" },
      };
      vi.mocked(apiGet).mockResolvedValueOnce({
        ...study,
        learning_language: "es",
      });
      await expect(prepared.synchronize(context)).rejects.toThrow(
        "invalid-data",
      );
      expect((await prepared.read(context)).data).toBeUndefined();
      vi.mocked(apiGet).mockResolvedValueOnce(study);
      await prepared.synchronize(context);
      const value = {
        word: "Look  Up",
        item_type: "phrase" as const,
        learning_language: "en" as const,
        source_type: "plain_text" as const,
        source_id: target,
        sentence_index: 1,
        context_sentence: "Look  Up!",
      };
      const lookup = { type: "reading.lookup" as const, value };
      await expect(
        access.save(
          "study",
          target,
          { ...lookup, value: { ...value, content_language: "es" } },
          version,
        ),
      ).rejects.toThrow("invalid-data");
      const binding = { ...version };
      const saving = access.save("study", target, lookup, binding);
      value.word = "changed";
      binding.content_revision = "other";
      const saved = await saving;
      const [pending] = await storage.operations(scopeA, 5);
      expect(pending.payload).toMatchObject({
        protocol_version: 3,
        learning_language: "en",
        content_revision: revision,
        command: {
          type: "reading.lookup",
          value: {
            word: "Look  Up",
            item_type: "phrase",
            learning_language: "en",
          },
        },
      });
      const result = {
        id: 1,
        status: "logged",
        learning_language: "en",
        item_type: "phrase",
        canonical_text: "look up",
      };
      const accepted = {
        protocol_version: 3,
        operation_id: saved.operation_id,
        learning_language: "en",
        domain: "study",
        target,
        content_revision: revision,
        basis: "sha256:" + "f".repeat(64),
        command_type: "reading.lookup",
        result,
      };
      vi.mocked(apiPost)
        .mockResolvedValueOnce({
          ...accepted,
          result: { ...result, canonical_text: "other" },
        })
        .mockResolvedValueOnce(accepted);
      vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
      runtime.setAvailable(true);
      await runtime.flush();
      expect(await storage.operations(scopeA, 5)).toEqual([pending]);
      now = 3000;
      await runtime.flush();
      runtime.setAvailable(false);
      expect(await storage.operations(scopeA, 5)).toEqual([]);
      expect(vi.mocked(apiPost).mock.calls.map(([, body]) => body)).toEqual(
        [0, 1].map(() => ({
          ...(pending.payload as object),
          operation_id: saved.operation_id,
        })),
      );
    });
    it("never starts a target attempt against a newly acquired content revision", async () => {
      const { storage, access } = await fixture();
      await expect(
        access.save(
          "reading-target",
          targetId,
          { type: "target.start", attempt_id: attemptId },
          { ...version, content_revision: "older" },
        ),
      ).rejects.toThrow("conflict");
      expect(await storage.operations(scopeA, 100)).toEqual([]);
      await expect(
        access.save("reading-target", targetId, {
          type: "target.start",
          attempt_id: attemptId,
        }),
      ).rejects.toThrow("conflict");
    });
    it("restores an offline target attempt and its help after account A to B to A", async () => {
      const { runtime, access } = await fixture();
      const first = await access.save(
        "reading-target",
        targetId,
        { type: "target.start", attempt_id: attemptId },
        version,
      );
      expect(first.target_attempt).toEqual({
        id: attemptId,
        evidence_count: 0,
        strongest_help: "none",
      });
      runtime.setScope(createCacheScope("https://learning.test", "b"));
      expect(
        (
          await learningSubjectResource("reading-target", targetId).read(
            await runtime.context(),
          )
        ).data,
      ).toBeUndefined();
      runtime.setScope(scopeA);
      await runtime.context();
      const resumed = await access.save(
        "reading-target",
        targetId,
        { type: "target.start", attempt_id: attemptId },
        version,
      );
      expect(resumed.operation_id).toBe(first.operation_id);
      expect(resumed.target_attempt).toEqual(first.target_attempt);
      const result = await access.save(
        "reading-target",
        targetId,
        {
          type: "target.help",
          attempt_id: attemptId,
          event_id: eventId,
          kind: "hint",
        },
        version,
      );
      expect(result.target_attempt).toEqual({
        id: attemptId,
        evidence_count: 1,
        strongest_help: "hint",
      });
      await access.save(
        "reading-target",
        targetId,
        {
          type: "target.complete",
          attempt_id: attemptId,
          evidence_count: 1,
        },
        version,
      );
      await expect(
        access.save(
          "reading-target",
          targetId,
          {
            type: "target.start",
            attempt_id: attemptId,
          },
          version,
        ),
      ).rejects.toThrow("conflict");
    });
    it("quarantines conflicting evidence and preserves dependent local edits", async () => {
      const { runtime, storage, access } = await fixture();
      const answer = await access.save(
        "reading-target",
        targetId,
        { type: "target.start", attempt_id: attemptId },
        version,
      );
      await access.save(
        "reading-target",
        targetId,
        {
          type: "target.help",
          attempt_id: attemptId,
          event_id: eventId,
          kind: "hint",
        },
        version,
      );
      vi.mocked(apiPost).mockRejectedValue(
        new ApiError(409, "learning_evidence_basis_conflict"),
      );
      runtime.setAvailable(true);
      await runtime.flush();
      await runtime.flush();
      runtime.setAvailable(false);
      expect(apiPost).toHaveBeenCalledTimes(1);
      expect(await storage.operations(scopeA, 100)).toEqual([]);
      const saved = await learningSubjectResource(
        "reading-target",
        targetId,
      ).read(await runtime.context());
      expect(saved.data).toMatchObject({
        failure: "conflict",
        data: { attempt: { evidence_count: 1, strongest_help: "hint" } },
      });
    });
    it.each([409, 403, 404, 410])(
      "fences a stale help disclosure after replay fails with %s",
      async (status) => {
        const { runtime, storage, access } = await fixture();
        vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
        const answer = await access.save(
          "reading-target",
          targetId,
          { type: "target.start", attempt_id: attemptId },
          version,
        );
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
              )?.command?.type === "target.help"
            ) {
              entered();
              await held;
            }
            return apply(scope, generation, batch);
          },
        );
        const correction = access.save(
          "reading-target",
          targetId,
          {
            type: "target.help",
            attempt_id: attemptId,
            event_id: eventId,
            kind: "hint",
          },
          version,
        );
        const rejected = expect(correction).rejects.toThrow("conflict");
        void rejected.catch(() => undefined);
        const failure = status === 409 ? "conflict" : "restricted";
        try {
          await started;
          vi.mocked(apiPost).mockRejectedValue(
            new ApiError(status, "learning_evidence_denied"),
          );
          runtime.setAvailable(true);
          await runtime.flush();
          runtime.setAvailable(false);
          const failed = await learningSubjectResource(
            "reading-target",
            targetId,
          ).read(await runtime.context());
          expect(failed.data).toMatchObject({
            failure,
            data: { attempt: { evidence_count: 0, strongest_help: "none" } },
            head: answer.operation_id,
            targetStartOperationId: answer.operation_id,
          });
          release();
          await rejected;
          const saved = await learningSubjectResource(
            "reading-target",
            targetId,
          ).read(await runtime.context());
          expect(saved.data).toMatchObject({
            failure,
            data: { attempt: { evidence_count: 0, strongest_help: "none" } },
            head: answer.operation_id,
            targetStartOperationId: answer.operation_id,
          });
          expect(await storage.operations(scopeA, 100)).toEqual([]);
          expect(apiPost).toHaveBeenCalledTimes(1);
        } finally {
          runtime.setAvailable(false);
          release();
          await Promise.allSettled([correction, rejected]);
        }
      },
    );
    it.each([403, 404, 410])(
      "fences a stale attempt start after preparation is denied with %s",
      async (status) => {
        const { runtime, storage, access } = await fixture();
        vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
        expect(await storage.operations(scopeA, 100)).toEqual([]);
        let enteredPreparation!: () => void, deny!: (reason: unknown) => void;
        const preparationStarted = new Promise<void>((resolve) => {
          enteredPreparation = resolve;
        });
        vi.mocked(apiGet).mockImplementationOnce(
          () =>
            new Promise((_resolve, reject) => {
              deny = reject;
              enteredPreparation();
            }) as never,
        );
        const apply = storage.apply.bind(storage);
        let enteredAnswer!: () => void, release!: () => void;
        const answerStarted = new Promise<void>((resolve) => {
          enteredAnswer = resolve;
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
              )?.command?.type === "target.start"
            ) {
              enteredAnswer();
              await held;
            }
            return apply(scope, generation, batch);
          },
        );
        runtime.setAvailable(true);
        const synchronizing = runtime.synchronize(
          learningSubjectResource("reading-target", targetId),
          true,
        );
        const synchronizationRejected = expect(
          synchronizing,
        ).rejects.toMatchObject({ status });
        void synchronizationRejected.catch(() => undefined);
        let answer: ReturnType<typeof access.save> | undefined;
        let rejected: Promise<void> | undefined;
        try {
          await preparationStarted;
          answer = access.save(
            "reading-target",
            targetId,
            { type: "target.start", attempt_id: attemptId },
            version,
          );
          rejected = expect(answer).rejects.toThrow("conflict");
          void rejected.catch(() => undefined);
          await answerStarted;
          deny(new ApiError(status, "learning_item_unavailable"));
          await synchronizationRejected;
          runtime.setAvailable(false);
          const restricted = await learningSubjectResource(
            "reading-target",
            targetId,
          ).read(await runtime.context());
          expect(restricted.data).toMatchObject({
            failure: "restricted",
            head: null,
          });
          expect(restricted.data?.data.attempt).toBeNull();
          release();
          await rejected;
          const saved = await learningSubjectResource(
            "reading-target",
            targetId,
          ).read(await runtime.context());
          expect(saved.data).toMatchObject({
            failure: "restricted",
            head: null,
          });
          expect(saved.data?.data.attempt).toBeNull();
          expect(await storage.operations(scopeA, 100)).toEqual([]);
          expect(apiPost).not.toHaveBeenCalled();
        } finally {
          runtime.setAvailable(false);
          deny?.(new ApiError(status, "learning_item_unavailable"));
          release();
          await Promise.allSettled([
            synchronizing,
            synchronizationRejected,
            answer,
            rejected,
          ]);
        }
      },
    );
    it("does not accept evidence when the atomic local write fails", async () => {
      const { storage, access } = await fixture();
      vi.spyOn(storage, "apply").mockRejectedValueOnce(
        new Error("disk unavailable"),
      );
      await expect(
        access.save(
          "reading-target",
          targetId,
          { type: "target.start", attempt_id: attemptId },
          version,
        ),
      ).rejects.toThrow("disk unavailable");
      expect(await storage.operations(scopeA, 100)).toEqual([]);
    });
    it("does not let a receipt clear a newer offline edit", async () => {
      const { runtime, storage, access } = await fixture();
      const answer = await access.save(
        "reading-target",
        targetId,
        { type: "target.start", attempt_id: attemptId },
        version,
      );
      let release!: (value: LearningReceipt) => void;
      vi.mocked(apiPost).mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            release = resolve;
          }) as never,
      );
      runtime.setAvailable(true);
      const sending = runtime.flush();
      await vi.waitFor(() => expect(release).toBeDefined());
      const correction = await access.save(
        "reading-target",
        targetId,
        {
          type: "target.help",
          attempt_id: attemptId,
          event_id: eventId,
          kind: "hint",
        },
        version,
      );
      release(receipt(vi.mocked(apiPost).mock.calls[0][1]));
      await sending;
      runtime.setAvailable(false);
      expect(
        (await storage.operations(scopeA, 100)).map((op) => op.id),
      ).toEqual([correction.operation_id]);
      const saved = await learningSubjectResource(
        "reading-target",
        targetId,
      ).read(await runtime.context());
      expect(saved.data).toMatchObject({
        head: correction.operation_id,
        data: { attempt: { evidence_count: 1, strongest_help: "hint" } },
      });
    });
  });
