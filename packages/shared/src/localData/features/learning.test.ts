import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import {
  apiGet,
  apiPost,
  ApiError,
  authService,
  getLocalLearningAccess,
  type LearningSnapshot,
  type LearningReceipt,
} from "@lumoralingo/api";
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
    .forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiPost).mockReset();
});
const basis = "sha256:" + "a".repeat(64),
  revision = "revision-1";
const version = { content_revision: revision, basis };
const scopeA = createCacheScope("https://learning.test", "a");
const snapshot = (
  domain: "sentence" | "reading" = "sentence",
): LearningSnapshot => ({
  protocol_version: 1,
  domain,
  target: "1",
  content_revision: revision,
  basis,
  data: {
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
    domain: "sentence" | "reading";
    target: string;
    command: { type: string };
  };
  return {
    protocol_version: 1,
    operation_id: request.operation_id,
    domain: request.domain,
    target: request.target,
    command_type: request.command.type,
    content_revision: revision,
    basis: "sha256:" + "b".repeat(64),
    result: { session_id: 7, transition_id: 8 },
  };
}

for (const adapter of ["sqlite", "indexeddb"] as const)
  describe(`learning evidence on ${adapter}`, () => {
    async function fixture(
      domain: "sentence" | "reading" = "sentence",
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
      await learningSubjectResource(domain, "1").synchronize(
        await runtime.context(),
      );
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
    it("opens not-due sentences for random practice without authorizing scheduled answers", async () => {
      const { runtime, storage, access } = await fixture();
      vi.mocked(apiGet).mockResolvedValueOnce({
        ...snapshot(),
        data: { ...snapshot().data, eligible: false },
      });
      const context = await runtime.context();
      await learningSubjectResource("sentence", "1").synchronize(context);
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
      await expect(
        access.save(
          "sentence",
          "1",
          { type: "sentence.answer", action: "easy" },
          version,
        ),
      ).rejects.toThrow("conflict");
      expect(await storage.operations(scopeA, 100)).toEqual([]);
    });
    it("keeps a lost response retry and chains subsequent corrections to the original answer", async () => {
      let now = 0;
      const { runtime, storage, access } = await fixture("sentence", () => now);
      const answer = await access.save(
        "sentence",
        "1",
        { type: "sentence.answer", action: "easy" },
        version,
      );
      vi.mocked(apiPost).mockRejectedValueOnce(
        new ApiError(503, "unavailable"),
      );
      runtime.setAvailable(true);
      await runtime.flush();
      runtime.setAvailable(false);
      const correction = await access.save(
        "sentence",
        "1",
        {
          type: "sentence.correct",
          action: "remembered",
          answer: answer.operation_id,
        },
        version,
      );
      expect(correction.answer_operation_id).toBe(answer.operation_id);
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
      const saved = await learningSubjectResource("sentence", "1").read(
        await runtime.context(),
      );
      expect(saved.data).toMatchObject({
        action: "remembered",
        answerRef: answer.operation_id,
        head: null,
      });
      const acknowledgement = await (
        await runtime.context()
      ).query({
        collection: "review-items",
        ids: ["review:accepted:sentence:1"],
        limit: 1,
      });
      expect(acknowledgement.records[0].value).toMatchObject({
        key: "sentence:1",
        transition: 8,
      });
    });
    it("opens a later prepared candidate after an answered item and an unavailable item", async () => {
      const { runtime, access } = await fixture();
      await access.save(
        "sentence",
        "1",
        { type: "sentence.answer", action: "easy" },
        version,
      );
      vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
      vi.mocked(apiGet).mockImplementation(async (path) => {
        if (path === "/api/review/queue?limit=100")
          return {
            items: [{ id: 1 }, { id: 2 }, { id: 3 }],
            count: 3,
          } as never;
        if (path.endsWith("/sentence/2"))
          throw new ApiError(404, "learning_item_unavailable");
        if (path.endsWith("/sentence/3"))
          return {
            ...snapshot(),
            target: "3",
            data: { ...snapshot().data, item: { id: 3 } },
          } as never;
        throw new Error(`Unexpected read: ${path}`);
      });
      runtime.setAvailable(true);
      const value = await access.read<{
        items: Array<{ id: number }>;
        preparation: unknown;
      }>({ type: "sentence.queue", limit: 20, random: false });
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
          .mock.calls.filter(([path]) => path.endsWith("/sentence/2")),
      ).toHaveLength(1);
    });
    it("retains per-target preparation backoff across restart while preparing later items", async () => {
      const { runtime, storage } = await fixture();
      await (
        await runtime.context()
      ).commit({
        origin: "remote",
        upserts: [
          projectedRecord("resource-snapshots", "learning:queue:sentence:due", {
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
            (recipe) => recipe.id === "learning:prepare:sentence",
          )!,
        };
      }
      vi.mocked(apiGet).mockImplementation(async (path) => {
        if (path.endsWith("/sentence/2"))
          throw new ApiError(503, "unavailable");
        return {
          ...snapshot(),
          target: "3",
          data: { ...snapshot().data, item: { id: 3 } },
        } as never;
      });
      const first = await restart();
      await first.recipe.run(await first.next.context());
      first.next.dispose();
      const second = await restart();
      await second.recipe.run(await second.next.context());
      expect(
        (
          await learningSubjectResource("sentence", "3").read(
            await second.next.context(),
          )
        ).data,
      ).toBeDefined();
      expect(
        vi
          .mocked(apiGet)
          .mock.calls.filter(([path]) => path.endsWith("/sentence/2")),
      ).toHaveLength(1);
    });
    it("allows explicit refresh to retry transient preparation immediately while ordinary reads retain backoff", async () => {
      const { runtime, access } = await fixture();
      vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
      let ready = false;
      vi.mocked(apiGet).mockImplementation(async (path) => {
        if (path === "/api/review/queue?limit=100")
          return { items: [{ id: 2 }], count: 1 } as never;
        if (path.endsWith("/sentence/2")) {
          if (!ready) throw new ApiError(503, "unavailable");
          return {
            ...snapshot(),
            target: "2",
            data: { ...snapshot().data, item: { id: 2 } },
          } as never;
        }
        throw new Error(`Unexpected read: ${path}`);
      });
      runtime.setAvailable(true);
      await expect(
        access.read({ type: "sentence.queue", limit: 20, random: false }),
      ).rejects.toThrow("missing");
      expect(
        vi
          .mocked(apiGet)
          .mock.calls.filter(([path]) => path.endsWith("/sentence/2")),
      ).toHaveLength(1);
      ready = true;
      await expect(
        access.read({ type: "sentence.queue", limit: 20, random: false }),
      ).rejects.toThrow("missing");
      expect(
        vi
          .mocked(apiGet)
          .mock.calls.filter(([path]) => path.endsWith("/sentence/2")),
      ).toHaveLength(1);
      const queue = await access.read<{ items: Array<{ id: number }> }>({
        type: "sentence.queue",
        limit: 20,
        random: false,
        refresh: true,
      });
      expect(queue.items.map((item) => item.id)).toEqual([2]);
      expect(
        vi
          .mocked(apiGet)
          .mock.calls.filter(([path]) => path.endsWith("/sentence/2")),
      ).toHaveLength(2);
      runtime.setAvailable(false);
    });
    it("reacquires a newly due item on explicit refresh without replacing pending evidence", async () => {
      const { runtime, storage, access } = await fixture();
      vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
      vi.mocked(apiGet).mockResolvedValueOnce({
        ...snapshot(),
        data: { ...snapshot().data, eligible: false },
      });
      await learningSubjectResource("sentence", "1").synchronize(
        await runtime.context(),
      );
      await (
        await runtime.context()
      ).commit({
        origin: "remote",
        upserts: [
          projectedRecord("resource-snapshots", "learning:queue:sentence:due", {
            items: [{ id: 1 }],
            count: 1,
          }),
        ],
      });
      expect(
        (
          await access.read<{ items: unknown[] }>({
            type: "sentence.queue",
            limit: 20,
            random: false,
          })
        ).items,
      ).toEqual([]);
      vi.mocked(apiGet).mockImplementation(async (path) =>
        path === "/api/review/queue?limit=100"
          ? ({ items: [{ id: 1 }], count: 1 } as never)
          : (snapshot() as never),
      );
      runtime.setAvailable(true);
      const queue = await access.read<{ items: Array<{ id: number }> }>({
        type: "sentence.queue",
        limit: 20,
        random: false,
        refresh: true,
      });
      expect(queue.items.map((item) => item.id)).toEqual([1]);
      runtime.setAvailable(false);
      const answer = await access.save(
        "sentence",
        "1",
        { type: "sentence.answer", action: "remembered" },
        version,
      );
      vi.mocked(apiGet).mockClear();
      runtime.setAvailable(true);
      await access.read({
        type: "sentence.queue",
        limit: 20,
        random: false,
        refresh: true,
      });
      runtime.setAvailable(false);
      expect(
        vi
          .mocked(apiGet)
          .mock.calls.filter(([path]) => path.endsWith("/sentence/1")),
      ).toHaveLength(0);
      expect(
        (await storage.operations(scopeA, 100)).map(
          (operation) => operation.id,
        ),
      ).toEqual([answer.operation_id]);
    });
    it("returns a partial local window without waiting for missing subjects", async () => {
      const { runtime, access } = await fixture();
      await (
        await runtime.context()
      ).commit({
        origin: "remote",
        upserts: [
          projectedRecord("resource-snapshots", "learning:queue:sentence:due", {
            items: [{ id: 2 }, { id: 1 }],
          }),
        ],
      });
      vi.mocked(apiGet).mockClear();
      const value = await access.read<{
        items: Array<{ id: number }>;
        preparation: unknown;
      }>({ type: "sentence.queue", limit: 20, random: false });
      expect(value.items.map((item) => item.id)).toEqual([1]);
      expect(value.preparation).toEqual({
        window: 2,
        ready: 1,
        missing: 1,
        conflicts: 0,
      });
      expect(apiGet).not.toHaveBeenCalled();
    });
    it("never saves an answer against a newly acquired content revision", async () => {
      const { storage, access } = await fixture();
      await expect(
        access.save(
          "sentence",
          "1",
          { type: "sentence.answer", action: "easy" },
          { ...version, content_revision: "older" },
        ),
      ).rejects.toThrow("conflict");
      expect(await storage.operations(scopeA, 100)).toEqual([]);
      await expect(
        access.save("sentence", "1", {
          type: "sentence.answer",
          action: "easy",
        }),
      ).rejects.toThrow("conflict");
    });
    it("restores an offline Reading session and saves normalized evidence after account A to B to A", async () => {
      const { runtime, access } = await fixture("reading");
      const first = await access.start<{ session_id: string }>(
        "reading",
        1,
        version,
      );
      runtime.setScope(createCacheScope("https://learning.test", "b"));
      expect(
        (
          await learningSubjectResource("reading", "1").read(
            await runtime.context(),
          )
        ).data,
      ).toBeUndefined();
      runtime.setScope(scopeA);
      await runtime.context();
      const resumed = await access.start<{
        session_id: string;
        resumed: boolean;
      }>("reading", 1, version);
      expect(resumed.session_id).toBe(first.session_id);
      expect(resumed.resumed).toBe(true);
      const result = await access.session("reading", first.session_id, {
        type: "reading.signal",
        session: first.session_id.slice(6),
        value: {
          unit_source_id: "plain_text:text:0",
          sentence_index: 1,
          sentence_text: "A difficult sentence.",
          query: " DIFFICULT ",
        },
      });
      expect(result.signal?.normalized_query).toBe("difficult");
      await access.session("reading", first.session_id, {
        type: "reading.complete",
        session: first.session_id.slice(6),
      });
      await expect(access.start("reading", 1, version)).rejects.toThrow(
        "conflict",
      );
    });
    it("quarantines conflicting evidence and preserves dependent local edits", async () => {
      const { runtime, storage, access } = await fixture();
      const answer = await access.save(
        "sentence",
        "1",
        { type: "sentence.answer", action: "easy" },
        version,
      );
      await access.save(
        "sentence",
        "1",
        {
          type: "sentence.correct",
          action: "remembered",
          answer: answer.operation_id,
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
      const saved = await learningSubjectResource("sentence", "1").read(
        await runtime.context(),
      );
      expect(saved.data).toMatchObject({
        failure: "conflict",
        action: "remembered",
      });
    });
    it.each([409, 403, 404, 410])(
      "fences a stale correction after replay fails with %s",
      async (status) => {
        const { runtime, storage, access } = await fixture();
        vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
        const answer = await access.save(
          "sentence",
          "1",
          { type: "sentence.answer", action: "easy" },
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
              )?.command?.type === "sentence.correct"
            ) {
              entered();
              await held;
            }
            return apply(scope, generation, batch);
          },
        );
        const correction = access.save(
          "sentence",
          "1",
          {
            type: "sentence.correct",
            action: "remembered",
            answer: answer.operation_id,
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
          const failed = await learningSubjectResource("sentence", "1").read(
            await runtime.context(),
          );
          expect(failed.data).toMatchObject({
            failure,
            action: "easy",
            head: answer.operation_id,
            answerRef: answer.operation_id,
          });
          release();
          await rejected;
          const saved = await learningSubjectResource("sentence", "1").read(
            await runtime.context(),
          );
          expect(saved.data).toMatchObject({
            failure,
            action: "easy",
            head: answer.operation_id,
            answerRef: answer.operation_id,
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
      "fences a stale answer after preparation is denied with %s",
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
              )?.command?.type === "sentence.answer"
            ) {
              enteredAnswer();
              await held;
            }
            return apply(scope, generation, batch);
          },
        );
        runtime.setAvailable(true);
        const synchronizing = runtime.synchronize(
          learningSubjectResource("sentence", "1"),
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
            "sentence",
            "1",
            { type: "sentence.answer", action: "easy" },
            version,
          );
          rejected = expect(answer).rejects.toThrow("conflict");
          void rejected.catch(() => undefined);
          await answerStarted;
          deny(new ApiError(status, "learning_item_unavailable"));
          await synchronizationRejected;
          runtime.setAvailable(false);
          const restricted = await learningSubjectResource(
            "sentence",
            "1",
          ).read(await runtime.context());
          expect(restricted.data).toMatchObject({
            failure: "restricted",
            head: null,
          });
          expect(restricted.data).not.toHaveProperty("action");
          release();
          await rejected;
          const saved = await learningSubjectResource("sentence", "1").read(
            await runtime.context(),
          );
          expect(saved.data).toMatchObject({
            failure: "restricted",
            head: null,
          });
          expect(saved.data).not.toHaveProperty("action");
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
          "sentence",
          "1",
          { type: "sentence.answer", action: "easy" },
          version,
        ),
      ).rejects.toThrow("disk unavailable");
      expect(await storage.operations(scopeA, 100)).toEqual([]);
    });
    it("does not let a receipt clear a newer offline edit", async () => {
      const { runtime, storage, access } = await fixture();
      const answer = await access.save(
        "sentence",
        "1",
        { type: "sentence.answer", action: "easy" },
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
        "sentence",
        "1",
        {
          type: "sentence.correct",
          action: "forgot",
          answer: answer.operation_id,
        },
        version,
      );
      release(receipt(vi.mocked(apiPost).mock.calls[0][1]));
      await sending;
      runtime.setAvailable(false);
      expect(
        (await storage.operations(scopeA, 100)).map((op) => op.id),
      ).toEqual([correction.operation_id]);
      const saved = await learningSubjectResource("sentence", "1").read(
        await runtime.context(),
      );
      expect(saved.data).toMatchObject({
        head: correction.operation_id,
        action: "forgot",
      });
    });
  });
