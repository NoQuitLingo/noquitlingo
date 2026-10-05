import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { IDBFactory, IDBKeyRange, IDBObjectStore } from "fake-indexeddb";
import { ApiError, authService, contentAnnotationsApi, type PdfAnnotationResponse } from "@lumoralingo/api";
import { createCacheScope } from "../../clientCache/identity";
import { parsePdfAnnotationInput, type PdfAnnotationInput } from "../../pdfAnnotations/contracts";
import { createLocalSqliteFixture } from "../testing/sqliteFixture";
import { createIndexedDbLocalDataStorage } from "../indexedDbStorage";
import { LocalDataRuntime } from "../runtime";
import {
  createLocalPdfAnnotation, createLocalPdfAnnotationsPort, pdfAnnotationsResource,
  registerPdfAnnotations, removeLocalPdfAnnotation,
} from "./annotations";

const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup.splice(0).reverse().forEach((fn) => fn());
  vi.restoreAllMocks(); vi.unstubAllGlobals();
});
const scope = createCacheScope("https://annotations.test", "a");
const sourceId = "pdf:book:0", revision = `sha256:${"a".repeat(64)}`;
const clientId = "8b6fd4ae-f312-4eba-a116-c06f4813f450";
const otherClientId = "8b6fd4ae-f312-4eba-a116-c06f4813f451";
const key = JSON.stringify([sourceId, revision]);
const editId = `annotations:edits:${key}`, syncId = `annotations:sync:${key}`;
const input: PdfAnnotationInput = {
  source_type: "pdf", source_id: sourceId, annotation_type: "highlight", document_revision: revision,
  page_index: 0, text: "Selected words", color: "yellow",
  rects: [{ left: 0.1, top: 0.2, width: 0.3, height: 0.04 }],
  coordinate_space: "page_normalized_top_left_v1",
};
const remote = (id: number, patch: Partial<PdfAnnotationResponse> = {}): PdfAnnotationResponse => ({
  ...parsePdfAnnotationInput(input), id, client_id: null, user_id: "a",
  created_at: "2026-01-01T00:00:00Z", updated_at: "2026-01-01T00:00:00Z", deleted_at: null, ...patch,
});
const receipt = (operationId: string, annotation = remote(42, { client_id: clientId })) => ({
  version: 1 as const, operation_id: operationId, annotation,
});
const deferred = <T,>() => {
  let resolve!: (value: T) => void, reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((next, fail) => { resolve = next; reject = fail; });
  return { promise, resolve, reject };
};

for (const adapter of ["sqlite", "indexeddb"] as const) describe(`PDF annotations on ${adapter}`, () => {
  async function fixture() {
    vi.stubGlobal("BroadcastChannel", undefined);
    vi.stubGlobal("IDBKeyRange", IDBKeyRange);
    const directory = adapter === "sqlite" ? mkdtempSync(join(tmpdir(), "pdf-annotations-")) : undefined;
    if (directory) cleanup.push(() => rmSync(directory, { recursive: true, force: true }));
    const filename = directory ? join(directory, "client-data.sqlite") : undefined;
    const factory = new IDBFactory(), connections: IDBDatabase[] = [];
    const open = factory.open.bind(factory);
    if (adapter === "indexeddb") vi.spyOn(factory, "open").mockImplementation((name, version) => {
      const request = open(name, version);
      request.addEventListener("success", () => connections.push(request.result));
      return request;
    });
    let closeStorage = () => {};
    async function openStorage() {
      const sql = filename ? await createLocalSqliteFixture(filename) : undefined;
      const storage = sql?.storage ?? await createIndexedDbLocalDataStorage(factory);
      const database = connections.at(-1);
      let closed = false;
      closeStorage = () => {
        if (closed) return;
        closed = true;
        if (sql) sql.close(); else database!.close();
      };
      cleanup.push(closeStorage);
      return storage;
    }
    let storage = await openStorage();
    const sync = vi.spyOn(contentAnnotationsApi, "sync").mockRejectedValue(new Error("unexpected sync"));
    const replay = vi.spyOn(contentAnnotationsApi, "replay").mockRejectedValue(new Error("unexpected replay"));
    vi.spyOn(authService, "captureLocalAdmissionGuard").mockReturnValue(() => true);
    let runtime!: LocalDataRuntime;
    // Owner-only restart retains the connection for transaction barriers/mocks.
    // reopen() below really closes it and opens the same file/factory/database.
    async function restart() {
      runtime?.dispose();
      runtime = new LocalDataRuntime(async () => storage);
      vi.spyOn(runtime, "wake").mockImplementation(() => undefined);
      runtime.setAvailable(false); runtime.setScope(scope); await runtime.context();
      const current = runtime;
      cleanup.push(() => current.dispose(), registerPdfAnnotations(current));
      return createLocalPdfAnnotationsPort(current);
    }
    await restart();
    return {
      get storage() { return storage; }, filename, sync, replay, restart, runtime: () => runtime,
      reopen: async () => {
        runtime.dispose(); closeStorage(); storage = await openStorage();
        return restart();
      },
      port: () => createLocalPdfAnnotationsPort(runtime),
      read: () => createLocalPdfAnnotationsPort(runtime).list(sourceId, revision, { localOnly: true }),
      rows: () => storage.query(scope, { collection: "pdf-annotations", parent: key, limit: 200 }),
      sweep: async () => pdfAnnotationsResource(sourceId, revision).synchronize(await runtime.context()),
    };
  }

  it("keeps its admitted local port through credential expiry but retires explicit revocation", async () => {
    const f = await fixture();
    vi.mocked(authService.captureLocalAdmissionGuard).mockRestore();
    authService.setStorage({ getItem: () => null, setItem() {}, removeItem() {} });
    authService.setSessionScope(scope);
    const port = f.port();
    const created = await port.create(clientId, input);
    await authService.clearTokens("expired");
    expect((await port.list(sourceId, revision, { localOnly: true })).items).toEqual([created]);
    await authService.clearTokens("revoked");
    await expect(port.list(sourceId, revision, { localOnly: true })).rejects.toMatchObject({ code: "retired" });
    expect(f.sync).not.toHaveBeenCalled();
    expect(f.replay).not.toHaveBeenCalled();
  });

  it("restores offline creates and deletion commands after real storage close/reopen without network", async () => {
    const f = await fixture();
    const created = await f.port().create(clientId, input);
    expect(created).toMatchObject({ id: `client:${clientId}`, status: "pending", client_id: clientId });
    expect(await f.storage.operations(scope, 100)).toEqual([
      expect.objectContaining({ id: clientId, entityId: created.id, payload: { action: "create", client_id: clientId, value: parsePdfAnnotationInput(input) } }),
    ]);
    const reopened = await f.reopen();
    expect((await reopened.list(sourceId, revision, { localOnly: true })).items).toEqual([created]);
    await reopened.remove(sourceId, revision, created.id);
    const commands = await f.storage.operations(scope, 100);
    expect(commands).toHaveLength(2);
    expect(commands[1].id).toMatch(/^[a-f0-9-]{36}$/);
    expect(commands[1].id).not.toBe(clientId);
    expect(commands[1].payload).toEqual({ action: "delete", source_id: sourceId, document_revision: revision, client_id: clientId });
    await f.reopen();
    expect((await f.read()).items).toEqual([]);
    expect((await f.rows()).records[0]).toMatchObject({ pendingOperation: commands[1].id, value: { id: created.id, deleted_at: expect.any(String), status: "pending" } });
    expect(await f.storage.operations(scope, 100)).toEqual(commands);
    expect(f.sync).not.toHaveBeenCalled(); expect(f.replay).not.toHaveBeenCalled();
  });

  it("restores complete historical text/geometry and deletes immutable legacy numeric IDs after real reopen", async () => {
    const f = await fixture();
    const historical = remote(7, {
      text: `  ${"ﬃ".repeat(20_000)}  `,
      rects: Array.from({ length: 257 }, () => ({ ...input.rects[0] })),
      coordinate_space: "pdf_user_space_v1", page_box: "cropBox", page_x: 10, page_y: 20,
      page_width: 200, page_height: 400, page_user_unit: 2, page_rotation: 90,
      pdf_quad_points: Array.from({ length: 257 }, () => ({ x1: 20, y1: 360, x2: 70, y2: 360, x3: 20, y3: 280, x4: 70, y4: 280 })),
    });
    f.sync.mockResolvedValue({ items: [historical], next_id: null }); await f.sweep();
    const stored = (await f.rows()).records[0];
    expect(stored.search).toHaveLength(16_384);
    expect(stored.value).toEqual({ ...historical, status: "saved" });
    await f.reopen();
    expect(await f.read()).toEqual({ items: [{ ...historical, status: "saved" }], complete: true, next: null });
    await f.port().remove(sourceId, revision, 7);
    const [deletion] = await f.storage.operations(scope, 100);
    expect(deletion.payload).toEqual({ action: "delete", annotation_id: 7, source_id: sourceId, document_revision: revision });
    const tombstone = (await f.rows()).records[0];
    expect(tombstone.value).toMatchObject({ id: 7, text: historical.text, rects: historical.rects, pdf_quad_points: historical.pdf_quad_points, deleted_at: expect.any(String) });
    await f.reopen();
    expect((await f.read()).items).toEqual([]);
    expect((await f.rows()).records[0]).toEqual(tombstone);
    expect(await f.storage.operations(scope, 100)).toEqual([deletion]);
    f.replay.mockResolvedValue(receipt(deletion.id, { ...historical, deleted_at: "2026-01-02T00:00:00Z" }));
    f.runtime().setAvailable(true); await f.runtime().flush(); f.runtime().setAvailable(false);
    expect(await f.storage.operations(scope, 100)).toEqual([]);
    await f.sweep(); // A later non-deleted server page cannot revive the tombstone.
    expect((await f.rows()).records[0].value).toEqual(tombstone.value);
    expect((await f.read()).items).toEqual([]);
  });

  it.each(["text", "rects", "quads"] as const)("rejects historical %s capacity without changing records or the partial checkpoint", async (limit) => {
    const f = await fixture();
    f.sync.mockResolvedValue({ items: [remote(1)], next_id: 1 }); await f.sweep();
    const previous = await f.rows(), snapshots = await f.storage.query(scope, { collection: "resource-snapshots", limit: 20 });
    const marker = await f.storage.checkpoint(scope, editId);
    const oversized = remote(3);
    if (limit === "text") oversized.text = "😀".repeat(300_000);
    if (limit === "rects") oversized.rects = Array.from({ length: 20_001 }, () => ({ ...input.rects[0] }));
    if (limit === "quads") Object.assign(oversized, {
      coordinate_space: "pdf_user_space_v1", page_box: "cropBox", page_x: 0, page_y: 0,
      page_width: 200, page_height: 400, page_user_unit: 1, page_rotation: 0,
      pdf_quad_points: Array.from({ length: 20_001 }, () => ({ x1: 20, y1: 360, x2: 70, y2: 360, x3: 20, y3: 280, x4: 70, y4: 280 })),
    });
    f.sync.mockResolvedValue({ items: [remote(2), oversized], next_id: null });
    f.runtime().setAvailable(true);
    await expect(f.runtime().synchronize(pdfAnnotationsResource(sourceId, revision), true)).rejects.toMatchObject({ code: "capacity", message: "capacity" });
    f.runtime().setAvailable(false);
    expect(f.runtime().refreshState(syncId)).toBe("failed");
    expect(await f.rows()).toEqual(previous);
    expect(await f.storage.query(scope, { collection: "resource-snapshots", limit: 20 })).toEqual(snapshots);
    expect(await f.storage.checkpoint(scope, editId)).toEqual(marker);
    expect((await f.read()).complete).toBe(false);
    await f.reopen();
    expect(await f.rows()).toEqual(previous);
    expect(await f.storage.checkpoint(scope, editId)).toEqual(marker);
    expect((await f.read()).complete).toBe(false);
  });

  it.each([403, 409])("projects authoritative admission for empty lists and omits issue after recovery from HTTP %s", async (status) => {
    const f = await fixture();
    expect(await f.read()).toEqual({ items: [], complete: false, next: null });
    f.sync.mockRejectedValue(new ApiError(status, "annotation_denied"));
    await expect(f.sweep()).rejects.toMatchObject({ status });
    const issue = status === 403 ? "restricted" : "conflict";
    expect(await f.read()).toEqual({ items: [], complete: false, next: null, issue });
    await f.reopen();
    expect(await f.read()).toEqual({ items: [], complete: false, next: null, issue });
    await expect(f.port().create(clientId, input)).rejects.toThrow(issue);
    expect(await f.storage.operations(scope, 100)).toEqual([]);
    f.sync.mockResolvedValue({ items: [], next_id: null }); await f.sweep();
    expect(await f.read()).toEqual({ items: [], complete: true, next: null });
  });

  it.each(["text", "rects", "quads", "envelope"] as const)("keeps strict new-create %s limits before any durable intent", async (limit) => {
    const f = await fixture();
    const oversized = { ...input };
    if (limit === "text") oversized.text = "x".repeat(4097);
    if (limit === "rects") oversized.rects = Array.from({ length: 257 }, () => ({ ...input.rects[0] }));
    if (limit === "quads") Object.assign(oversized, {
      coordinate_space: "pdf_user_space_v1", page_box: "cropBox", page_x: 0, page_y: 0,
      page_width: 200, page_height: 400, page_user_unit: 1, page_rotation: 0,
      pdf_quad_points: Array.from({ length: 257 }, () => ({ x1: 20, y1: 360, x2: 70, y2: 360, x3: 20, y3: 280, x4: 70, y4: 280 })),
    });
    if (limit === "envelope") Object.assign(oversized, { extra: "x".repeat(128 * 1024) });
    await expect(f.port().create(clientId, oversized)).rejects.toThrow("Invalid PDF annotation");
    expect((await f.rows()).records).toEqual([]);
    expect(await f.storage.operations(scope, 100)).toEqual([]);
    expect(await f.storage.checkpoint(scope, editId)).toBeNull();
  });

  it("reuses one durable intent for an exact UUID retry and refuses changed geometry", async () => {
    const f = await fixture();
    const [first, retry] = await Promise.all([f.port().create(clientId, input), f.port().create(clientId, input)]);
    expect(retry).toEqual(first);
    await f.restart();
    expect(await f.port().create(clientId, input)).toEqual(first);
    await expect(f.port().create(clientId, { ...input, rects: [{ left: 0.2, top: 0.2, width: 0.3, height: 0.04 }] })).rejects.toThrow("conflict");
    expect((await f.rows()).records).toHaveLength(1);
    expect(await f.storage.operations(scope, 100)).toHaveLength(1);
    expect((await f.read()).items).toEqual([first]);
  });

  it("replays a lost response with the same UUID and keeps a single stable annotation ID", async () => {
    const f = await fixture();
    await f.port().create(clientId, input);
    const effects = new Map<string, ReturnType<typeof receipt>>();
    f.replay.mockImplementation(async (id) => {
      const result = effects.get(id) ?? receipt(id);
      effects.set(id, result);
      if (f.replay.mock.calls.length === 1) throw new Error("response lost after server commit");
      return result;
    });
    f.runtime().setAvailable(true); await f.runtime().flush(); f.runtime().setAvailable(false);
    expect(await f.storage.operations(scope, 100)).toHaveLength(1);
    expect((await f.read()).items[0].status).toBe("pending");
    await f.reopen();
    f.runtime().setAvailable(true); await f.runtime().flush(); f.runtime().setAvailable(false);
    expect(f.replay.mock.calls.map(([id]) => id)).toEqual([clientId, clientId]);
    expect(effects.size).toBe(1);
    expect(await f.storage.operations(scope, 100)).toEqual([]);
    expect((await f.read()).items).toEqual([expect.objectContaining({ id: `client:${clientId}`, status: "saved" })]);
    expect((await f.rows()).records).toHaveLength(1);
  });

  it("acks a late create without reviving a newer local delete or clearing its intent", async () => {
    const f = await fixture(), started = deferred<void>(), reply = deferred<ReturnType<typeof receipt>>();
    await f.port().create(clientId, input);
    await f.reopen();
    expect(await f.storage.operations(scope, 100)).toHaveLength(1);
    f.replay.mockImplementationOnce(async () => { started.resolve(); return reply.promise; });
    f.runtime().setAvailable(true);
    const sending = f.runtime().flush();
    await started.promise;
    f.runtime().setAvailable(false);
    await f.port().remove(sourceId, revision, `client:${clientId}`);
    const commands = await f.storage.operations(scope, 100), deletion = commands[1];
    try {
      reply.resolve(receipt(clientId)); await sending;
      expect((await f.read()).items).toEqual([]);
      expect(await f.storage.operations(scope, 100)).toEqual([deletion]);
      expect((await f.rows()).records[0]).toMatchObject({ pendingOperation: deletion.id, value: { deleted_at: expect.any(String), status: "pending" } });
      f.replay.mockResolvedValue(receipt(deletion.id, remote(42, { client_id: clientId, deleted_at: "2026-01-02T00:00:00Z" })));
      f.runtime().setAvailable(true); await f.runtime().flush(); f.runtime().setAvailable(false);
      expect(await f.storage.operations(scope, 100)).toEqual([]);
      expect((await f.rows()).records[0].pendingOperation).toBeNull();
      expect((await f.read()).items).toEqual([]);
      // A normal later sweep cannot revive this terminal tombstone.
      f.sync.mockResolvedValue({ items: [remote(42, { client_id: clientId })], next_id: null });
      await f.sweep();
      expect((await f.read()).items).toEqual([]);
    } finally { reply.resolve(receipt(clientId)); await sending; }
  });

  it.each(["operation", "geometry", "account", "source", "revision"] as const)("does not ack a create receipt with mismatched %s", async (mismatch) => {
    const f = await fixture();
    await f.port().create(clientId, input);
    const response = receipt(clientId);
    if (mismatch === "operation") response.operation_id = otherClientId;
    if (mismatch === "geometry") response.annotation.rects = [{ left: 0.3, top: 0.2, width: 0.3, height: 0.04 }];
    if (mismatch === "account") response.annotation.user_id = "b";
    if (mismatch === "source") response.annotation.source_id = "pdf:other:0";
    if (mismatch === "revision") response.annotation.document_revision = `sha256:${"b".repeat(64)}`;
    f.replay.mockResolvedValue(response);
    f.runtime().setAvailable(true); await f.runtime().flush(); f.runtime().setAvailable(false);
    expect(await f.storage.operations(scope, 100)).toHaveLength(1);
    expect((await f.read()).items[0]).toMatchObject({ id: `client:${clientId}`, status: "pending", text: input.text });
  });

  it.each([403, 409, 422])("preserves failed replay geometry and fences a parked delete for HTTP %s", async (status) => {
    const f = await fixture();
    await f.port().create(clientId, input);
    const apply = f.storage.apply.bind(f.storage), started = deferred<void>(), release = deferred<void>();
    vi.spyOn(f.storage, "apply").mockImplementation(async (currentScope, generation, batch) => {
      if ((batch.operation?.payload as { action?: string } | undefined)?.action === "delete") {
        started.resolve(); await release.promise;
      }
      return apply(currentScope, generation, batch);
    });
    const editing = f.port().remove(sourceId, revision, `client:${clientId}`);
    const rejected = expect(editing).rejects.toThrow("conflict");
    void rejected.catch(() => undefined);
    const failure = status === 403 ? "restricted" : "conflict";
    f.replay.mockRejectedValue(new ApiError(status, "annotation_denied"));
    try {
      await started.promise;
      f.runtime().setAvailable(true); await f.runtime().flush(); f.runtime().setAvailable(false);
      const preserved = (await f.read()).items;
      expect(preserved[0]).toMatchObject({ ...parsePdfAnnotationInput(input), status: failure, deleted_at: null });
      expect((await f.storage.checkpoint(scope, editId))?.snapshot).toBe(`${clientId}:${failure}`);
      release.resolve(); await rejected;
      expect((await f.read()).items).toEqual(preserved);
      await expect(f.port().remove(sourceId, revision, `client:${clientId}`)).rejects.toThrow(failure);
      expect(await f.storage.operations(scope, 100)).toEqual([]);
      // Quarantine retains the original payload; it is not a server receipt.
      expect((await f.rows()).records[0].value).toMatchObject({ text: input.text, status: failure });
      expect(f.replay).toHaveBeenCalledTimes(1);
    } finally { release.resolve(); await Promise.allSettled([editing, rejected]); }
  });

  it.each([403, 409])("commits sync admission and its fence atomically against a parked delete for HTTP %s", async (status) => {
    const f = await fixture();
    await f.port().create(clientId, input);
    const apply = f.storage.apply.bind(f.storage), started = deferred<void>(), release = deferred<void>();
    vi.spyOn(f.storage, "apply").mockImplementation(async (currentScope, generation, batch) => {
      if (batch.operation?.id !== clientId && batch.operation) { started.resolve(); await release.promise; }
      return apply(currentScope, generation, batch);
    });
    const editing = f.port().remove(sourceId, revision, `client:${clientId}`);
    const rejected = expect(editing).rejects.toThrow("conflict");
    void rejected.catch(() => undefined);
    f.sync.mockRejectedValue(new ApiError(status, "annotation_denied"));
    try {
      await started.promise;
      await expect(f.sweep()).rejects.toMatchObject({ status });
      const state = status === 403 ? "restricted" : "conflict";
      const admission = await f.storage.query(scope, { collection: "resource-snapshots", ids: [`annotations:admission:${key}`], limit: 1 });
      expect(admission.records[0].value).toEqual({ state });
      expect((await f.storage.checkpoint(scope, editId))?.snapshot).toMatch(new RegExp(`:${state}$`));
      release.resolve(); await rejected;
      await expect(f.port().remove(sourceId, revision, `client:${clientId}`)).rejects.toThrow(state);
      expect((await f.read()).items[0]).toMatchObject({ text: input.text, status: "pending", deleted_at: null });
      expect(await f.storage.operations(scope, 100)).toHaveLength(1);
    } finally { release.resolve(); await Promise.allSettled([editing, rejected]); }
  });

  it("rejects a remote page that started before a newer local delete was acknowledged", async () => {
    const f = await fixture();
    f.sync.mockResolvedValue({ items: [remote(7)], next_id: null }); await f.sweep();
    const started = deferred<void>(), reply = deferred<{ items: PdfAnnotationResponse[]; next_id: number | null }>();
    f.sync.mockImplementationOnce(async () => { started.resolve(); return reply.promise; });
    const sweeping = f.sweep(), rejected = expect(sweeping).rejects.toThrow("conflict");
    void rejected.catch(() => undefined);
    try {
      await started.promise;
      await f.port().remove(sourceId, revision, 7);
      const [deletion] = await f.storage.operations(scope, 100);
      f.replay.mockResolvedValue(receipt(deletion.id, remote(7, { deleted_at: "2026-01-02T00:00:00Z" })));
      f.runtime().setAvailable(true); await f.runtime().flush(); f.runtime().setAvailable(false);
      expect(await f.storage.operations(scope, 100)).toEqual([]);
      const marker = await f.storage.checkpoint(scope, editId);
      reply.resolve({ items: [remote(7)], next_id: null }); await rejected;
      expect(await f.storage.checkpoint(scope, editId)).toEqual(marker);
      expect((await f.read()).items).toEqual([]);
    } finally { reply.resolve({ items: [remote(7)], next_id: null }); await Promise.allSettled([sweeping, rejected]); }
  });

  it("returns committed highlights while an independent refresh is waiting and retains them on failure", async () => {
    const f = await fixture();
    f.sync.mockResolvedValue({ items: [remote(7)], next_id: null }); await f.sweep();
    const started = deferred<void>(), reply = deferred<{ items: PdfAnnotationResponse[]; next_id: number | null }>();
    f.sync.mockImplementationOnce(async () => { started.resolve(); return reply.promise; });
    f.runtime().setAvailable(true);
    const reading = f.port().list(sourceId, revision);
    await started.promise;
    const refreshing = f.runtime().synchronize(pdfAnnotationsResource(sourceId, revision));
    const rejected = expect(refreshing).rejects.toThrow("refresh offline");
    void rejected.catch(() => undefined);
    try {
      // The read completes even though its independent network refresh is held.
      expect((await reading).items).toEqual([expect.objectContaining({ id: 7, status: "saved" })]);
      reply.reject(new Error("refresh offline")); await rejected;
      expect((await f.read()).items).toHaveLength(1);
      expect(f.runtime().refreshState(syncId)).toBe("failed");
    } finally {
      reply.reject(new Error("refresh offline"));
      await Promise.allSettled([reading, refreshing, rejected]); f.runtime().setAvailable(false);
    }
  });

  it("does not publish sync completion when a remote page commit fails", async () => {
    const f = await fixture();
    f.sync.mockResolvedValue({ items: [remote(1)], next_id: 1 }); await f.sweep();
    const previous = await f.storage.query(scope, { collection: "resource-snapshots", limit: 20 });
    const marker = await f.storage.checkpoint(scope, editId), apply = f.storage.apply.bind(f.storage);
    vi.spyOn(f.storage, "apply").mockImplementation((currentScope, generation, batch) => {
      if (batch.origin === "remote") throw new Error("annotation-disk-full");
      return apply(currentScope, generation, batch);
    });
    f.sync.mockResolvedValue({ items: [remote(2)], next_id: null });
    await expect(f.sweep()).rejects.toThrow("annotation-disk-full");
    expect(await f.storage.query(scope, { collection: "resource-snapshots", limit: 20 })).toEqual(previous);
    expect(await f.storage.checkpoint(scope, editId)).toEqual(marker);
    expect((await f.read()).complete).toBe(false);
    expect((await f.read()).items.map((item) => item.id)).toEqual([1]);
  });

  it("keeps committed annotations and the partial cursor after an HTTP page failure and restart", async () => {
    const f = await fixture();
    f.sync.mockResolvedValueOnce({ items: [remote(1)], next_id: 1 }).mockRejectedValueOnce(new Error("page offline"));
    f.runtime().setAvailable(true);
    const resource = pdfAnnotationsResource(sourceId, revision);
    await f.runtime().synchronize(resource, true);
    await expect(f.runtime().synchronize(resource, true)).rejects.toThrow("page offline");
    f.runtime().setAvailable(false);
    expect(f.runtime().refreshState(resource.id)).toBe("failed");
    expect((await f.read()).items).toEqual([expect.objectContaining({ id: 1, status: "saved" })]);
    await f.restart();
    expect((await f.read()).items).toHaveLength(1);
    f.sync.mockResolvedValue({ items: [remote(2)], next_id: null }); await f.sweep();
    expect(f.sync.mock.calls.map((call) => call[2])).toEqual([undefined, 1, 1]);
    expect((await f.read()).complete).toBe(true);
  });

  it("uses two keyset pages and explicit old-ID tombstones without deleting absent legacy IDs", async () => {
    const f = await fixture();
    f.sync.mockResolvedValueOnce({ items: Array.from({ length: 100 }, (_, i) => remote(i + 1)), next_id: 100 })
      .mockResolvedValueOnce({ items: [remote(101)], next_id: null });
    await f.sweep(); await f.sweep();
    expect(f.sync.mock.calls.map((call) => call[2])).toEqual([undefined, 100]);
    expect((await f.rows()).records).toHaveLength(101);
    const first = await f.read();
    expect(first.items).toHaveLength(16); expect(first.next).not.toBeNull(); expect(first.complete).toBe(true);
    const ids: Array<number | string> = first.items.map((item) => item.id);
    let after = first.next;
    while (after) {
      const page = await f.port().list(sourceId, revision, { localOnly: true, after });
      ids.push(...page.items.map((item) => item.id)); after = page.next;
    }
    expect(new Set(ids).size).toBe(101); expect(ids.every((id) => typeof id === "number")).toBe(true);
    expect((await f.storage.query(scope, { collection: "resource-snapshots", ids: [syncId], limit: 1 })).records[0].value).toMatchObject({ coverage: "complete", cursor: { after: null } });
    f.sync.mockResolvedValue({ items: [remote(1, { deleted_at: "2026-01-02T00:00:00Z" })], next_id: null });
    await f.sweep();
    expect(f.sync.mock.calls.at(-1)?.[2]).toBeUndefined();
    expect((await f.rows()).records).toHaveLength(101);
    expect((await f.rows()).records.find((row) => row.id === "server:2")?.value).toMatchObject({ id: 2, deleted_at: null });
    expect((await f.read()).items.some((item) => item.id === 1)).toBe(false);
    f.sync.mockResolvedValue({ items: [remote(1), remote(101)], next_id: null });
    await f.sweep();
    expect((await f.rows()).records.find((row) => row.id === "server:1")?.value).toMatchObject({ deleted_at: "2026-01-02T00:00:00Z" });
    expect((await f.read()).items.some((item) => item.id === 1)).toBe(false);
    // A completed sweep has no time lease: old saved rows remain eligible.
    vi.spyOn(Date, "now").mockReturnValue(Date.now() + 10 * 365 * 24 * 60 * 60 * 1000);
    expect((await f.read()).complete).toBe(true);
    await f.port().remove(sourceId, revision, 2);
    expect((await f.storage.operations(scope, 100))[0].payload).toEqual({ action: "delete", annotation_id: 2, source_id: sourceId, document_revision: revision });
  });

  it("continues a local read after its character budget without skipping or repeating IDs", async () => {
    const f = await fixture();
    const rect = { left: 0.123456789012345, top: 0.234567890123456, width: 0.345678901234567, height: 0.045678901234567 };
    f.sync.mockResolvedValue({ items: Array.from({ length: 20 }, (_, i) => remote(i + 1, { text: "x".repeat(4096), rects: Array.from({ length: 256 }, () => ({ ...rect })) })), next_id: null });
    await f.sweep();
    const first = await f.read();
    expect(first.items.length).toBeGreaterThan(0); expect(first.items.length).toBeLessThan(16);
    expect(first.items.reduce((chars, item) => chars + JSON.stringify(item).length, 0)).toBeLessThanOrEqual(256 * 1024);
    const ids = first.items.map((item) => item.id);
    let after = first.next;
    expect(after).not.toBeNull();
    while (after) {
      const page = await f.port().list(sourceId, revision, { localOnly: true, after });
      ids.push(...page.items.map((item) => item.id)); after = page.next;
    }
    expect(ids).toHaveLength(20); expect(new Set(ids).size).toBe(20);
  });

  it.each(["account", "source", "revision", "cursor", "unordered", "oversize"] as const)("rejects an invalid sync %s without committing any page or progress", async (invalid) => {
    const f = await fixture();
    let items = [remote(1)], next_id: number | null = null;
    if (invalid === "account") items[0].user_id = "b";
    if (invalid === "source") items[0].source_id = "pdf:other:0";
    if (invalid === "revision") items[0].document_revision = `sha256:${"b".repeat(64)}`;
    if (invalid === "cursor") next_id = 2;
    if (invalid === "unordered") items = [remote(2), remote(1)];
    if (invalid === "oversize") items = Array.from({ length: 101 }, (_, i) => remote(i + 1));
    f.sync.mockResolvedValue({ items, next_id });
    await expect(f.sweep()).rejects.toThrow("invalid-data");
    expect((await f.rows()).records).toEqual([]);
    expect((await f.storage.query(scope, { collection: "resource-snapshots", limit: 20 })).records).toEqual([]);
    expect(await f.storage.checkpoint(scope, editId)).toBeNull();
  });

  it("discards a late receipt and retires the original port across account A-B-A", async () => {
    const f = await fixture(), port = f.port(), started = deferred<void>(), reply = deferred<ReturnType<typeof receipt>>();
    await port.create(clientId, input);
    f.replay.mockImplementationOnce(async () => { started.resolve(); return reply.promise; });
    f.runtime().setAvailable(true); const sending = f.runtime().flush();
    try {
      await started.promise;
      f.runtime().setAvailable(false);
      f.runtime().setScope(createCacheScope("https://annotations.test", "b"));
      await f.runtime().context();
      expect((await f.port().list(sourceId, revision, { localOnly: true })).items).toEqual([]);
      f.runtime().setScope(scope); await f.runtime().context();
      reply.resolve(receipt(clientId)); await sending;
      await expect(port.list(sourceId, revision, { localOnly: true })).rejects.toThrow("retired");
      expect(await f.storage.operations(scope, 100)).toHaveLength(1);
      expect((await f.read()).items[0].status).toBe("pending");
      expect((await f.storage.checkpoint(scope, editId))?.snapshot).toBe(clientId);
    } finally { reply.resolve(receipt(clientId)); await sending; }
  });

  it("publishes local acceptance and saved status only after their respective commits", async () => {
    const f = await fixture(), apply = f.storage.apply.bind(f.storage);
    const entered = deferred<void>(), release = deferred<void>();
    const applying = vi.spyOn(f.storage, "apply").mockImplementation(async (currentScope, generation, batch) => {
      if (batch.operation) { entered.resolve(); await release.promise; }
      return apply(currentScope, generation, batch);
    });
    let accepted = false;
    const creating = f.port().create(clientId, input).then((value) => { accepted = true; return value; });
    try {
      await entered.promise;
      expect(accepted).toBe(false); expect((await f.read()).items).toEqual([]);
      expect(await f.storage.operations(scope, 100)).toEqual([]);
      release.resolve(); await creating;
    } finally { release.resolve(); await creating; }
    const ackEntered = deferred<void>(), ackRelease = deferred<void>();
    applying.mockImplementation(async (currentScope, generation, batch) => {
      if (batch.receipt) { ackEntered.resolve(); await ackRelease.promise; }
      return apply(currentScope, generation, batch);
    });
    f.replay.mockResolvedValue(receipt(clientId));
    f.runtime().setAvailable(true); const sending = f.runtime().flush();
    try {
      await ackEntered.promise;
      expect((await f.read()).items[0].status).toBe("pending");
      expect(await f.storage.operations(scope, 100)).toHaveLength(1);
      ackRelease.resolve(); await sending; f.runtime().setAvailable(false);
      expect((await f.read()).items[0].status).toBe("saved");
    } finally { ackRelease.resolve(); await sending; f.runtime().setAvailable(false); }
  });

  it.each(["create", "delete"] as const)("rolls back a failed %s journal transaction without publishing success", async (action) => {
    const f = await fixture(), observed = vi.fn();
    if (action === "delete") await f.port().create(clientId, input);
    const previous = await f.read(), commands = await f.storage.operations(scope, 100);
    const marker = await f.storage.checkpoint(scope, editId);
    const unsubscribe = f.port().subscribe(sourceId, revision, observed); cleanup.push(unsubscribe);
    let controls: DatabaseSync | undefined;
    if (f.filename) {
      controls = new DatabaseSync(f.filename); cleanup.push(() => controls?.close());
      controls.exec("CREATE TRIGGER reject_annotation_intent BEFORE INSERT ON local_operations BEGIN SELECT RAISE(ABORT, 'intent-disk-full'); END");
    } else {
      const put = IDBObjectStore.prototype.put;
      vi.spyOn(IDBObjectStore.prototype, "put").mockImplementation(function (this: IDBObjectStore, value, key) {
        if (this.name === "operations") throw new DOMException("intent-disk-full", "QuotaExceededError");
        return put.call(this, value, key);
      });
    }
    const writing = action === "create" ? f.port().create(clientId, input) : f.port().remove(sourceId, revision, `client:${clientId}`);
    await expect(writing).rejects.toThrow("intent-disk-full");
    expect(observed).not.toHaveBeenCalled();
    expect(await f.read()).toEqual(previous); expect(await f.storage.operations(scope, 100)).toEqual(commands);
    expect(await f.storage.checkpoint(scope, editId)).toEqual(marker);
    await f.restart();
    expect(await f.read()).toEqual(previous);
    expect(f.replay).not.toHaveBeenCalled();
  });

  it("keeps pending status and the command when receipt persistence fails", async () => {
    const f = await fixture();
    await f.port().create(clientId, input);
    const apply = f.storage.apply.bind(f.storage);
    vi.spyOn(f.storage, "apply").mockImplementation((currentScope, generation, batch) => {
      if (batch.receipt) throw new Error("receipt-disk-full");
      return apply(currentScope, generation, batch);
    });
    f.replay.mockResolvedValue(receipt(clientId));
    f.runtime().setAvailable(true); await f.runtime().flush(); f.runtime().setAvailable(false);
    expect((await f.read()).items[0].status).toBe("pending");
    expect(await f.storage.operations(scope, 100)).toHaveLength(1);
    expect((await f.storage.checkpoint(scope, editId))?.snapshot).toBe(clientId);
  });

  it("validates minimal manual native geometry before any durable intent", async () => {
    const f = await fixture();
    const native: PdfAnnotationInput = {
      ...input, coordinate_space: "pdf_user_space_v1", page_box: "cropBox",
      page_x: 10, page_y: 20, page_width: 200, page_height: 400, page_user_unit: 2, page_rotation: 90,
      pdf_quad_points: [{ x1: 20, y1: 360, x2: 70, y2: 360, x3: 20, y3: 280, x4: 70, y4: 280 }],
    };
    await expect(createLocalPdfAnnotation(otherClientId, { ...native, page_user_unit: null }, f.runtime())).rejects.toThrow("Invalid PDF annotation");
    await expect(createLocalPdfAnnotation(otherClientId, { ...native, pdf_quad_points: [{ x1: 20, y1: 20, x2: 20, y2: 20, x3: 20, y3: 20, x4: 20, y4: 20 }] }, f.runtime())).rejects.toThrow("Invalid PDF annotation");
    expect(await f.storage.operations(scope, 100)).toEqual([]);
    const created = await f.port().create(clientId, native);
    expect(created).toMatchObject({ coordinate_space: "pdf_user_space_v1", pdf_quad_points: native.pdf_quad_points, page_user_unit: 2 });
    await expect(removeLocalPdfAnnotation("pdf:other:0", revision, created.id, f.runtime())).rejects.toThrow("missing");
    expect(await f.storage.operations(scope, 100)).toHaveLength(1);
  });
});
