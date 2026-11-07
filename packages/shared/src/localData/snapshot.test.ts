import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createCacheScope } from "../clientCache/identity";
import { navigationSummaryResource } from "../clientCache/resources/navigation";
import { createIndexedDbLocalDataStorage } from "./indexedDbStorage";
import { LocalDataRuntime, readLocalResource } from "./runtime";
import { snapshotLocalResource } from "./snapshot";
import { projectedRecord } from "./records";
import { createLocalSqliteFixture } from "./testing/sqliteFixture";

const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((dispose) => dispose());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});
const scope = createCacheScope("https://home.test", "account-a");
const summary = (title = "Saved shelf") => ({
  schema_version: "1.0",
  collections: {
    reading: {
      count: 1,
      previews: [{ id: "book", source_type: "epub", item_id: "book", title }],
    },
    podcast: { count: 0, previews: [] },
    audiobook: { count: 0, previews: [] },
    "visual-reading": { count: 0, previews: [] },
  },
});

for (const adapter of ["sqlite", "indexeddb"] as const) {
  describe(`Home snapshot admission on ${adapter}`, () => {
    async function fixture() {
      vi.stubGlobal("BroadcastChannel", undefined);
      vi.stubGlobal("IDBKeyRange", IDBKeyRange);
      const directory =
        adapter === "sqlite"
          ? mkdtempSync(join(tmpdir(), "home-admission-"))
          : undefined;
      if (directory)
        cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
      const factory = new IDBFactory();
      const connections: IDBDatabase[] = [];
      const open = factory.open.bind(factory);
      vi.spyOn(factory, "open").mockImplementation((name, version) => {
        const request = open(name, version);
        request.addEventListener("success", () =>
          connections.push(request.result),
        );
        return request;
      });
      const request = vi.fn(async () => Response.json(summary()));
      const resource = snapshotLocalResource(
        "navigation",
        navigationSummaryResource(request, {
          locale: "en-US",
          previewLimit: 12,
        }),
      );
      let runtime: LocalDataRuntime;
      let close = () => {};
      async function reopen() {
        runtime?.dispose();
        close();
        const sql = directory
          ? await createLocalSqliteFixture(
              join(directory, "client-data.sqlite"),
            )
          : undefined;
        const storage =
          sql?.storage ?? (await createIndexedDbLocalDataStorage(factory));
        const database = connections.at(-1);
        let closed = false;
        close = () => {
          if (closed) return;
          closed = true;
          if (sql) sql.close();
          else database!.close();
        };
        cleanup.push(close);
        runtime = new LocalDataRuntime(async () => storage);
        runtime.setAvailable(false);
        runtime.setScope(scope);
        await runtime.context();
        const owner = runtime;
        cleanup.push(() => owner.dispose());
      }
      await reopen();
      return {
        request,
        resource,
        runtime: () => runtime,
        reopen,
        synchronize: async (force = false) => {
          runtime.setAvailable(true);
          try {
            await runtime.synchronize(resource, force);
          } finally {
            runtime.setAvailable(false);
          }
        },
        read: () => readLocalResource(runtime, resource, { localOnly: true }),
      };
    }

    it("reads the payload and its admission marker from one coherent query", async () => {
      const f = await fixture();
      await f.synchronize();
      const context = await f.runtime().context();
      const query = context.query.bind(context);
      const read = vi
        .spyOn(context, "query")
        .mockImplementationOnce(async (input) => {
          const result = await query(input);
          await context.commit({
            origin: "remote",
            upserts: [
              projectedRecord(
                "resource-snapshots",
                f.resource.id,
                summary("Denied replacement"),
              ),
              projectedRecord(
                "resource-snapshots",
                `${f.resource.id}:admission`,
                { restricted: true },
              ),
            ],
          });
          return result;
        });
      const snapshot = await f.resource.read(context);
      expect(snapshot.data?.collections.reading.previews[0].title).toBe(
        "Saved shelf",
      );
      expect(read).toHaveBeenCalledOnce();
      await expect(f.resource.read(context)).rejects.toMatchObject({
        code: "restricted",
      });
    });

    it("does not let an unreadable payload mask a saved restriction", async () => {
      const f = await fixture();
      await f.synchronize();
      f.request.mockResolvedValue(Response.json({}, { status: 403 }));
      await expect(f.synchronize(true)).rejects.toBeDefined();
      const context = await f.runtime().context();
      const query = context.query.bind(context);
      vi.spyOn(context, "query").mockImplementation((input) => {
        if (input.ids?.includes(f.resource.id))
          return Promise.reject(new SyntaxError("Unreadable saved payload"));
        return query(input);
      });
      await expect(f.resource.read(context)).rejects.toMatchObject({
        code: "restricted",
      });
    });

    it.each([403, 404, 410])(
      "persists a confirmed %s restriction without deleting history, and retries explicitly",
      async (status) => {
        const f = await fixture();
        await f.synchronize();
        const saved = await f.read();
        expect(saved.collections.reading.previews[0].title).toBe("Saved shelf");
        f.request.mockResolvedValue(Response.json({}, { status }));
        await expect(f.synchronize(true)).rejects.toBeDefined();
        await expect(f.read()).rejects.toMatchObject({ code: "restricted" });
        await f.reopen();
        await expect(f.read()).rejects.toMatchObject({ code: "restricted" });
        const calls = f.request.mock.calls.length;
        await expect(f.synchronize()).rejects.toMatchObject({
          code: "restricted",
        });
        expect(f.request).toHaveBeenCalledTimes(calls);
        f.request.mockResolvedValue(
          Response.json(summary("Revalidated shelf")),
        );
        f.runtime().setAvailable(true);
        const recovered = await readLocalResource(f.runtime(), f.resource, {
          refresh: true,
        });
        f.runtime().setAvailable(false);
        expect(recovered.collections.reading.previews[0].title).toBe(
          "Revalidated shelf",
        );
        await f.reopen();
        expect((await f.read()).collections.reading.previews[0].title).toBe(
          "Revalidated shelf",
        );
      },
    );

    it.each([401, 500])(
      "keeps saved metadata on a non-authoritative %s refresh failure",
      async (status) => {
        const f = await fixture();
        await f.synchronize();
        const saved = await f.read();
        f.request.mockResolvedValue(Response.json({}, { status }));
        await expect(f.synchronize(true)).rejects.toBeDefined();
        expect(await f.read()).toEqual(saved);
        await f.reopen();
        expect(await f.read()).toEqual(saved);
      },
    );

    it("does not clear a restriction on an invalid replacement", async () => {
      const f = await fixture();
      await f.synchronize();
      f.request.mockResolvedValue(Response.json({}, { status: 403 }));
      await expect(f.synchronize(true)).rejects.toBeDefined();
      f.request.mockResolvedValue(Response.json({ collections: {} }));
      await expect(f.synchronize(true)).rejects.toBeDefined();
      await expect(f.read()).rejects.toMatchObject({ code: "restricted" });
      await f.reopen();
      await expect(f.read()).rejects.toMatchObject({ code: "restricted" });
    });

    it("cannot restrict a reactivated account from an old A-to-B-to-A request", async () => {
      const f = await fixture();
      await f.synchronize();
      const saved = await f.read();
      let resolve!: (response: Response) => void;
      let entered!: () => void;
      const started = new Promise<void>((done) => {
        entered = done;
      });
      f.request.mockImplementationOnce(() => {
        entered();
        return new Promise<Response>((done) => {
          resolve = done;
        });
      });
      const old = f.synchronize(true);
      await started;
      f.runtime().setScope(createCacheScope("https://home.test", "account-b"));
      await f.runtime().context();
      f.runtime().setScope(scope);
      await f.runtime().context();
      resolve(Response.json({}, { status: 403 }));
      await old;
      expect(await f.read()).toEqual(saved);
    });
  });
}
