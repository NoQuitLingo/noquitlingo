import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { ApiError, authService, contentNotesApi } from "@lumoralingo/api";
import { createCacheScope } from "../../clientCache/identity";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { createIndexedDbLocalDataStorage } from "../indexedDbStorage";
import { LocalDataRuntime } from "../runtime";
import { editLocalNote, notesLocalResource, registerNotes } from "./notes";
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((fn) => fn());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const scope = createCacheScope("https://notes.test", "a"),
  id = "8b6fd4ae-f312-4eba-a116-c06f4813f450";

for (const adapter of ["sqlite", "indexeddb"] as const)
  describe(`notes replay on ${adapter}`, () => {
    async function fixture(now: () => number = Date.now) {
      vi.stubGlobal("BroadcastChannel", undefined);
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      const sql =
        adapter === "sqlite" ? await createLocalSqliteFixture() : undefined;
      if (sql) cleanup.push(sql.close);
      const storage =
        sql?.storage ??
        (await createIndexedDbLocalDataStorage(new IDBFactory()));
      const runtime = new LocalDataRuntime(async () => storage, now);
      vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
      runtime.setAvailable(false);
      cleanup.push(() => runtime.dispose());
      runtime.setScope(scope);
      await runtime.context();
      vi.spyOn(authService, "captureLocalAdmissionGuard").mockReturnValue(
        () => true,
      );
      cleanup.push(registerNotes(runtime));
      return { runtime, storage };
    }
    it("keeps conflicting text and blocks later edits for the same note", async () => {
      const { runtime, storage } = await fixture();
      await editLocalNote(
        {
          action: "create",
          value: {
            id,
            source_type: "epub",
            source_id: "epub:book:0",
            body: "Draft",
            anchor: { kind: "chapter" },
          },
        },
        runtime,
      );
      await editLocalNote(
        {
          action: "update",
          note_id: id,
          value: { expected_version: 1, body: "Newer text" },
        },
        runtime,
      );
      const replay = vi
        .spyOn(contentNotesApi, "replay")
        .mockRejectedValue(new ApiError(409, "content_note_version_conflict"));
      runtime.setAvailable(true);
      await runtime.flush();
      await runtime.flush();
      runtime.setAvailable(false);
      expect(replay).toHaveBeenCalledTimes(1);
      expect(await storage.operations(scope, 100)).toEqual([]);
      const saved = await notesLocalResource("epub", "epub:book:0").read(
        await runtime.context(),
      );
      expect(saved.data?.[0]).toMatchObject({
        body: "Newer text",
        status: "conflict",
      });
      await expect(
        editLocalNote(
          {
            action: "update",
            note_id: id,
            value: { expected_version: 2, body: "Later text" },
          },
          runtime,
        ),
      ).rejects.toThrow("conflict");
    });
    for (const action of ["update", "delete"] as const)
      it.each([409, 422, 403, 404, 410])(
        `fences a stale ${action} after replay fails with %s`,
        async (status) => {
          const { runtime, storage } = await fixture();
          await editLocalNote(
            {
              action: "create",
              value: {
                id,
                source_type: "epub",
                source_id: "epub:book:0",
                body: "Draft",
                anchor: { kind: "chapter" },
              },
            },
            runtime,
          );
          const [operation] = await storage.operations(scope, 100);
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
                    { command?: { action?: string } } | undefined
                )?.command?.action === action
              ) {
                entered();
                await held;
              }
              return apply(scope, generation, batch);
            },
          );
          const editing = editLocalNote(
            action === "update"
              ? {
                  action,
                  note_id: id,
                  value: { expected_version: 1, body: "Stale text" },
                }
              : { action, note_id: id, expected_version: 1 },
            runtime,
          );
          const rejected = expect(editing).rejects.toThrow("conflict");
          void rejected.catch(() => undefined);
          const failure = [403, 404, 410].includes(status)
            ? "restricted"
            : "conflict";
          const replay = vi
            .spyOn(contentNotesApi, "replay")
            .mockRejectedValue(new ApiError(status, "content_note_denied"));
          try {
            await started;
            runtime.setAvailable(true);
            await runtime.flush();
            runtime.setAvailable(false);
            const failed = await notesLocalResource("epub", "epub:book:0").read(
              await runtime.context(),
            );
            expect(failed.data?.[0]).toMatchObject({
              body: "Draft",
              version: 1,
              deleted: false,
              status: failure,
              anchor: { kind: "chapter" },
            });
            expect(
              (await storage.checkpoint(scope, "notes:edits"))?.snapshot,
            ).toBe(`${operation.id}:${failure}`);
            release();
            await rejected;
            const saved = await notesLocalResource("epub", "epub:book:0").read(
              await runtime.context(),
            );
            expect(saved.data).toEqual(failed.data);
            expect(await storage.operations(scope, 100)).toEqual([]);
            expect(replay).toHaveBeenCalledTimes(1);
          } finally {
            runtime.setAvailable(false);
            release();
            await Promise.allSettled([editing, rejected]);
          }
        },
      );
    it.each([409, 422, 403, 404, 410])(
      "retries a stale failure write without overwriting newer text for %s",
      async (status) => {
        let now = 0;
        const { runtime, storage } = await fixture(() => now);
        await editLocalNote(
          {
            action: "create",
            value: {
              id,
              source_type: "epub",
              source_id: "epub:book:0",
              body: "Draft",
              anchor: { kind: "chapter" },
            },
          },
          runtime,
        );
        const [operation] = await storage.operations(scope, 100);
        const failure = [403, 404, 410].includes(status)
          ? "restricted"
          : "conflict";
        const replay = vi
          .spyOn(contentNotesApi, "replay")
          .mockRejectedValue(new ApiError(status, "content_note_denied"));
        const quarantine = vi.spyOn(storage, "quarantine");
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
              batch.origin === "local" &&
              !batch.operation &&
              batch.upserts?.some(
                (row) =>
                  row.collection === "notes" &&
                  (row.value as { status?: string }).status === failure,
              )
            ) {
              entered();
              await held;
            }
            return apply(scope, generation, batch);
          },
        );
        runtime.setAvailable(true);
        const sending = runtime.flush();
        void sending.catch(() => undefined);
        let editing: ReturnType<typeof editLocalNote> | undefined;
        try {
          await started;
          runtime.setAvailable(false);
          editing = editLocalNote(
            {
              action: "update",
              note_id: id,
              value: { expected_version: 1, body: "Newer text" },
            },
            runtime,
          );
          void editing.catch(() => undefined);
          const newer = await editing;
          const marker = await storage.checkpoint(scope, "notes:edits");
          release();
          await sending;
          const saved = await notesLocalResource("epub", "epub:book:0").read(
            await runtime.context(),
          );
          expect(saved.data?.[0]).toEqual(newer);
          expect(await storage.checkpoint(scope, "notes:edits")).toEqual(
            marker,
          );
          const pending = await storage.operations(scope, 100);
          expect(pending).toHaveLength(2);
          expect(pending.map((entry) => entry.state)).toEqual([
            "pending",
            "pending",
          ]);
          expect(pending[0].id).toBe(operation.id);
          expect(pending[1].payload).toMatchObject({
            note: {
              body: "Newer text",
              version: 2,
              deleted: false,
              status: "pending",
            },
          });
          expect(quarantine).not.toHaveBeenCalled();
          expect(replay).toHaveBeenCalledTimes(1);
          runtime.setAvailable(true);
          await runtime.flush();
          expect(replay).toHaveBeenCalledTimes(1);
          now = 3000; // Retry the stale local projection after bounded cooldown.
          await runtime.flush();
          runtime.setAvailable(false);
          const failed = await notesLocalResource("epub", "epub:book:0").read(
            await runtime.context(),
          );
          expect(failed.data?.[0]).toEqual({ ...newer, status: failure });
          expect(
            (await storage.checkpoint(scope, "notes:edits"))?.snapshot,
          ).toBe(`${operation.id}:${failure}`);
          expect(quarantine).toHaveBeenCalledExactlyOnceWith(
            scope,
            operation.id,
            failure,
          );
          expect(await storage.operations(scope, 100)).toEqual([]);
          expect(replay).toHaveBeenCalledTimes(2);
        } finally {
          runtime.setAvailable(false);
          release();
          await Promise.allSettled([sending, editing]);
        }
      },
    );
  });
