import { afterEach, describe, expect, it, vi } from "vitest";
import {
  unwrapPdfReaderMessage,
  wrapPdfReaderMessage,
  type PdfReaderSession,
} from "../utils/pdfReaderSession";
import {
  createPdfAnnotationsHost,
  type PdfAnnotationsHostMessage,
} from "./bridge";
import {
  parsePdfAnnotationInput,
  type PdfAnnotation,
  type PdfAnnotationsPort,
} from "./contracts";

const revision = `sha256:${"a".repeat(64)}`;
const otherRevision = `sha256:${"b".repeat(64)}`;
const clientId = "11111111-1111-4111-8111-111111111111";
const session: PdfReaderSession = {
  version: 1,
  id: "annotation-session-0001",
  scope: '["https://native.test","alice"]',
  sourceId: "pdf:book:0",
  baseUrl: "https://native.test",
  displayUntil: 100_000,
};
const input = {
  source_type: "pdf",
  source_id: session.sourceId,
  annotation_type: "highlight",
  document_revision: revision,
  page_index: 1,
  text: "saved words",
  rects: [{ left: 0.1, top: 0.1, width: 0.3, height: 0.1 }],
  color: "yellow",
};
const annotation = (): PdfAnnotation => ({
  ...parsePdfAnnotationInput(input),
  id: `client:${clientId}`,
  client_id: clientId,
  user_id: "alice",
  status: "pending",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  deleted_at: null,
});
const deferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
};
async function settle() {
  for (let i = 0; i < 12; i++) await Promise.resolve();
}
afterEach(() => vi.useRealTimers());
const retainedSession: PdfReaderSession = {
  ...session,
  version: 2,
  displayUntil: null,
  admission: "retained-local",
};
function setup(readerSession: PdfReaderSession = session) {
  let clock = 1_000,
    active = true;
  const replies: PdfAnnotationsHostMessage[] = [];
  const observers = new Map<string, () => void>();
  const unsubscribes: string[] = [];
  const port: PdfAnnotationsPort = {
    list: vi.fn(async () => ({
      items: [annotation()],
      complete: false,
      next: { order: `client:${clientId}`, id: `client:${clientId}` },
    })),
    create: vi.fn(async () => annotation()),
    remove: vi.fn(async () => {}),
    subscribe: vi.fn((_source, rev, listener) => {
      observers.set(rev, listener);
      return () => {
        observers.delete(rev);
        unsubscribes.push(rev);
      };
    }),
  };
  const manifest = vi.fn<
    Parameters<typeof createPdfAnnotationsHost>[0]["getManifest"]
  >(async () => ({
    sourceId: session.sourceId,
    revision,
    pageCount: 3,
  }));
  const host = createPdfAnnotationsHost({
    session: readerSession,
    port,
    isCurrent: () => active,
    getManifest: manifest,
    postMessage: (message) => replies.push(message),
    now: () => clock,
  });
  let serial = 0;
  const request = (
    fields: Record<string, unknown>,
    overrides: Record<string, unknown> = {},
  ) =>
    host.handle({
      type: "PDF_ANNOTATIONS_REQUEST",
      requestId: ++serial,
      expiresAt: clock + 15_000,
      ...fields,
      ...overrides,
    });
  return {
    port,
    host,
    replies,
    manifest,
    request,
    observers,
    unsubscribes,
    setClock: (value: number) => {
      clock = value;
    },
    retire: () => {
      active = false;
    },
  };
}
const list = { operation: "list", sourceId: session.sourceId, revision };
const create = { operation: "create", clientId, value: input };

describe("native annotation host boundaries", () => {
  it.each([session, retainedSession])(
    "requires the calling envelope fence and refuses foreign sources, revisions and extra capabilities (session v$version)",
    async (readerSession) => {
      const state = setup(readerSession);
      const packet = {
        type: "PDF_ANNOTATIONS_REQUEST",
        requestId: 1,
        expiresAt: 16_000,
        ...list,
      };
      for (const foreign of [
        { ...readerSession, scope: "bob" },
        { ...readerSession, sourceId: "pdf:other:0" },
        { ...readerSession, id: "another-session-0001" },
      ]) {
        expect(
          state.host.handle(
            unwrapPdfReaderMessage(
              wrapPdfReaderMessage(foreign, packet),
              readerSession,
            ),
          ),
        ).toBe(false);
      }
      state.request({ ...list, sourceId: "pdf:other:0" });
      state.request({ ...list, revision: "sha256:bad" });
      state.request({ ...list, url: "https://evil.test", account: "bob" });
      state.request({ ...create, value: { ...input, user_id: "bob" } });
      await settle();
      expect(state.port.list).not.toHaveBeenCalled();
      expect(state.port.create).not.toHaveBeenCalled();
      expect(state.replies).toHaveLength(4);
      expect(
        state.replies.every(
          (reply) =>
            reply.type === "PDF_ANNOTATIONS_RESULT" &&
            !reply.ok &&
            reply.code === "invalid-data",
        ),
      ).toBe(true);
    },
  );

  it("allows retained local list/create/delete after days and stops on real retirement", async () => {
    const state = setup(retainedSession);
    state.setClock(7 * 86_400_000);
    state.request({ ...list, options: { localOnly: true } });
    await settle();
    state.request(create);
    await settle();
    const remove = {
      operation: "delete",
      sourceId: session.sourceId,
      revision,
      id: `client:${clientId}`,
    };
    state.request(remove);
    await settle();
    expect(state.port.list).toHaveBeenCalledTimes(1);
    expect(state.port.create).toHaveBeenCalledTimes(1);
    expect(state.port.remove).toHaveBeenCalledTimes(1);
    expect(
      state.replies.filter(
        (reply) => reply.type === "PDF_ANNOTATIONS_RESULT" && reply.ok,
      ),
    ).toHaveLength(3);
    state.retire();
    state.observers.get(revision)!();
    state.request(list);
    state.request(create);
    state.request(remove);
    await settle();
    expect(state.port.list).toHaveBeenCalledTimes(1);
    expect(state.port.create).toHaveBeenCalledTimes(1);
    expect(state.port.remove).toHaveBeenCalledTimes(1);
    expect(state.replies).toHaveLength(3);
    state.host.dispose();
  });

  it("refuses an expired leased session", async () => {
    const state = setup(session);
    state.setClock(100_000);
    state.request(list);
    state.request(create);
    await settle();
    expect(state.port.list).not.toHaveBeenCalled();
    expect(state.port.create).not.toHaveBeenCalled();
    expect(state.replies).toEqual([]);
    state.host.dispose();
  });

  it("rejects malformed geometry, annotation IDs and bounded cursors before storage", async () => {
    const state = setup();
    state.request({
      ...create,
      value: {
        ...input,
        rects: [{ left: 0.9, top: 0, width: 0.3, height: 0.1 }],
      },
    });
    await settle();
    for (const id of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "client:bad"]) {
      state.request({
        operation: "delete",
        sourceId: session.sourceId,
        revision,
        id,
      });
      await settle();
    }
    for (const after of [
      { order: "", id: "x" },
      { order: "a".repeat(201), id: "x" },
      { order: "x", id: "x", revision: otherRevision },
    ]) {
      state.request({ ...list, options: { after } });
      await settle();
    }
    expect(state.port.create).not.toHaveBeenCalled();
    expect(state.port.remove).not.toHaveBeenCalled();
    expect(state.port.list).not.toHaveBeenCalled();
    expect(
      state.replies.every(
        (reply) =>
          reply.type === "PDF_ANNOTATIONS_RESULT" &&
          !reply.ok &&
          reply.code === "invalid-data",
      ),
    ).toBe(true);
  });

  it("checks exact manifest revision and page bounds, then fences expiry after the await", async () => {
    const state = setup();
    state.manifest.mockResolvedValueOnce({
      sourceId: session.sourceId,
      revision: otherRevision,
      pageCount: 3,
    });
    state.request(create);
    await settle();
    state.request({ ...create, value: { ...input, page_index: 3 } });
    await settle();
    const loading = deferred<{
      sourceId: string;
      revision: string;
      pageCount: number;
    }>();
    state.manifest.mockReturnValueOnce(loading.promise);
    state.request(create);
    state.setClock(16_001);
    loading.resolve({ sourceId: session.sourceId, revision, pageCount: 3 });
    await settle();
    expect(state.port.create).not.toHaveBeenCalled();
    expect(state.replies).toEqual([
      {
        type: "PDF_ANNOTATIONS_RESULT",
        requestId: 1,
        ok: false,
        code: "conflict",
      },
      {
        type: "PDF_ANNOTATIONS_RESULT",
        requestId: 2,
        ok: false,
        code: "invalid-data",
      },
    ]);
  });

  it("reports a missing manifest as retryable storage failure and saves the original client ID once", async () => {
    const state = setup();
    state.manifest.mockResolvedValueOnce(null);
    state.request(create);
    await settle();
    expect(state.replies[0]).toMatchObject({
      requestId: 1,
      ok: false,
      code: "storage-unavailable",
    });
    expect(state.port.create).not.toHaveBeenCalled();

    state.request(create);
    await settle();
    expect(state.replies[1]).toMatchObject({ requestId: 2, ok: true });
    expect(state.port.create).toHaveBeenCalledExactlyOnceWith(
      clientId,
      expect.objectContaining({ document_revision: revision }),
    );
  });

  it("fences session retirement while resolving the manifest", async () => {
    const state = setup(),
      loading = deferred<{
        sourceId: string;
        revision: string;
        pageCount: number;
      }>();
    state.manifest.mockReturnValueOnce(loading.promise);
    state.request(create);
    state.retire();
    loading.resolve({ sourceId: session.sourceId, revision, pageCount: 3 });
    await settle();
    expect(state.port.create).not.toHaveBeenCalled();
    expect(state.replies).toEqual([]);
  });

  it("limits active storage calls, consumes IDs globally, and rejects invalid deadlines", async () => {
    const state = setup(),
      loading = deferred<Awaited<ReturnType<PdfAnnotationsPort["list"]>>>();
    vi.mocked(state.port.list).mockReturnValue(loading.promise);
    for (let i = 0; i < 5; i++) state.request(list);
    state.request(create, { requestId: 1 });
    expect(state.port.list).toHaveBeenCalledTimes(4);
    expect(state.replies).toEqual([
      {
        type: "PDF_ANNOTATIONS_RESULT",
        requestId: 5,
        ok: false,
        code: "storage-unavailable",
      },
    ]);
    state.setClock(16_001);
    loading.resolve({ items: [], complete: true, next: null });
    await settle();
    expect(state.replies).toHaveLength(1);
    state.request(list, { expiresAt: 16_001 });
    state.request(list, { expiresAt: 32_000 });
    await settle();
    expect(state.replies.slice(1)).toEqual([
      {
        type: "PDF_ANNOTATIONS_RESULT",
        requestId: 7,
        ok: false,
        code: "retired",
      },
      {
        type: "PDF_ANNOTATIONS_RESULT",
        requestId: 8,
        ok: false,
        code: "invalid-data",
      },
    ]);
  });

  it("releases request slots after a stalled native read reaches its deadline", async () => {
    vi.useFakeTimers();
    const state = setup();
    vi.mocked(state.port.list).mockImplementation(() => new Promise(() => {}));
    for (let i = 0; i < 4; i++) state.request(list);
    expect(state.port.list).toHaveBeenCalledTimes(4);
    state.setClock(16_001);
    await vi.advanceTimersByTimeAsync(15_001);
    vi.mocked(state.port.list).mockResolvedValue({
      items: [],
      complete: true,
      next: null,
    });
    state.request(list);
    await settle();
    expect(state.port.list).toHaveBeenCalledTimes(5);
    expect(state.replies).toEqual([
      {
        type: "PDF_ANNOTATIONS_RESULT",
        requestId: 5,
        ok: true,
        result: { items: [], complete: true, next: null },
      },
    ]);
    state.host.dispose();
  });

  it("preserves pagination, changes subscriptions with revision, and releases them on disposal", async () => {
    const state = setup(),
      after = { order: "server:1", id: "server:1" };
    state.request({
      ...list,
      options: { after, localOnly: true, refresh: false },
    });
    await settle();
    expect(state.port.list).toHaveBeenCalledWith(session.sourceId, revision, {
      after,
      localOnly: true,
      refresh: false,
      signal: expect.any(AbortSignal),
    });
    expect(state.replies[0]).toMatchObject({
      ok: true,
      result: { complete: false, next: { id: `client:${clientId}` } },
    });
    state.observers.get(revision)!();
    expect(state.replies.at(-1)).toEqual({
      type: "PDF_ANNOTATIONS_CHANGED",
      revision,
    });
    vi.mocked(state.port.list).mockResolvedValueOnce({
      items: [],
      complete: true,
      next: null,
    });
    state.request({ ...list, revision: otherRevision });
    await settle();
    expect(state.unsubscribes).toEqual([revision]);
    state.host.dispose();
    expect(state.unsubscribes).toEqual([revision, otherRevision]);
    expect(state.host.handle({ type: "UNRELATED" })).toBe(false);
  });

  it("delegates retry identity unchanged and only notifies after the durable commit", async () => {
    const state = setup(),
      commit = deferred<PdfAnnotation>();
    let saved: PdfAnnotation | undefined;
    vi.mocked(state.port.create).mockImplementation(async (id) => {
      expect(id).toBe(clientId);
      if (saved) return saved;
      saved = await commit.promise;
      state.observers.get(revision)!();
      return saved;
    });
    state.request(create);
    await settle();
    expect(state.replies).toEqual([]);
    commit.resolve(annotation());
    await settle();
    state.request(create);
    await settle();
    expect(state.port.create).toHaveBeenCalledTimes(2);
    expect(
      state.replies.filter((reply) => reply.type === "PDF_ANNOTATIONS_CHANGED"),
    ).toHaveLength(1);
    expect(
      state.replies.filter(
        (reply) => reply.type === "PDF_ANNOTATIONS_RESULT" && reply.ok,
      ),
    ).toHaveLength(2);
    state.request({
      operation: "delete",
      sourceId: session.sourceId,
      revision,
      id: `client:${clientId}`,
    });
    await settle();
    expect(state.port.remove).toHaveBeenCalledWith(
      session.sourceId,
      revision,
      `client:${clientId}`,
    );
  });

  it("suppresses late replies without rolling back an accepted create, and redacts failures", async () => {
    const state = setup(),
      commit = deferred<PdfAnnotation>();
    vi.mocked(state.port.create).mockReturnValueOnce(commit.promise);
    state.request(create);
    await settle();
    state.host.dispose();
    commit.resolve(annotation());
    await settle();
    expect(state.port.create).toHaveBeenCalledTimes(1);
    expect(state.replies).toEqual([]);
    const failure = setup();
    vi.mocked(failure.port.list).mockRejectedValueOnce(
      new Error("private sqlite path /account/secret"),
    );
    failure.request(list);
    await settle();
    expect(failure.replies).toEqual([
      {
        type: "PDF_ANNOTATIONS_RESULT",
        requestId: 1,
        ok: false,
        code: "storage-unavailable",
      },
    ]);
  });

  it("bounds UTF-8 transport bytes independently of historical geometry and new-create limits", async () => {
    const state = setup();
    state.request({ ...list, raw: "x".repeat(512 * 1024) });
    await settle();
    expect(state.port.list).not.toHaveBeenCalled();
    expect(state.replies.at(-1)).toMatchObject({
      ok: false,
      code: "invalid-data",
    });
    // Historical READ keeps original text and geometry beyond new CREATE limits.
    const historical = {
      ...annotation(),
      text: `  ${"界".repeat(5000)}  `,
      rects: Array.from({ length: 300 }, () => ({ ...input.rects[0] })),
    };
    vi.mocked(state.port.list).mockResolvedValueOnce({
      items: [historical],
      complete: true,
      next: null,
    });
    state.request(list);
    await settle();
    expect(state.replies.at(-1)).toMatchObject({
      ok: true,
      result: { items: [historical] },
    });
    state.request({ ...create, value: { ...input, text: historical.text } });
    await settle();
    state.request({ ...create, value: { ...input, rects: historical.rects } });
    await settle();
    expect(state.port.create).not.toHaveBeenCalled();
    expect(state.replies.slice(-2)).toEqual([
      expect.objectContaining({ ok: false, code: "invalid-data" }),
      expect.objectContaining({ ok: false, code: "invalid-data" }),
    ]);
    const large = { ...annotation(), text: "x".repeat(4096) };
    vi.mocked(state.port.list).mockResolvedValueOnce({
      items: Array.from({ length: 200 }, () => large),
      complete: true,
      next: null,
    });
    state.request(list);
    await settle();
    expect(state.replies.at(-1)).toMatchObject({ ok: false, code: "capacity" });
    // Below the character cap, above the byte cap; each business record fits.
    const unicode = { ...annotation(), text: "界".repeat(30_000) };
    const items = Array.from({ length: 6 }, () => unicode);
    expect(wrapPdfReaderMessage(session, { items }).length).toBeLessThan(
      512 * 1024,
    );
    vi.mocked(state.port.list).mockResolvedValueOnce({
      items,
      complete: true,
      next: null,
    });
    state.request(list);
    await settle();
    expect(state.replies.at(-1)).toMatchObject({ ok: false, code: "capacity" });
  });
});
