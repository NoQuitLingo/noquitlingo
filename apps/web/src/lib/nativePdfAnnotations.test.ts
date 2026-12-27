// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  parsePdfAnnotationInput,
  type PdfAnnotation,
} from "@noquitlingo/shared/pdf-annotations";
import {
  unwrapPdfReaderMessage,
  wrapPdfReaderMessage,
  type PdfReaderSession,
} from "@noquitlingo/shared/pdf-reader";
import { createNativePdfAnnotationsPort } from "./nativePdfAnnotations";

const native = vi.hoisted(() => ({
  active: true,
  session: null as unknown,
  listeners: new Set<() => void>(),
}));
vi.mock("./nativePdfSession", () => ({
  getNativePdfSession: () => native.session,
  isNativePdfSessionActive: () => native.active,
  subscribeNativePdfSession: (listener: () => void) => {
    native.listeners.add(listener);
    return () => {
      native.listeners.delete(listener);
    };
  },
}));
const revision = `sha256:${"a".repeat(64)}`;
const otherRevision = `sha256:${"b".repeat(64)}`;
const clientId = "11111111-1111-4111-8111-111111111111";
const session: PdfReaderSession = {
  version: 1,
  id: "annotation-client-0001",
  scope: '["https://native.test","alice"]',
  sourceId: "pdf:book:0",
  baseUrl: "https://native.test",
  displayUntil: Number.MAX_SAFE_INTEGER,
};
const input = parsePdfAnnotationInput({
  source_type: "pdf",
  source_id: session.sourceId,
  annotation_type: "highlight",
  document_revision: revision,
  page_index: 1,
  text: "saved words",
  rects: [{ left: 0.1, top: 0.1, width: 0.3, height: 0.1 }],
  color: "yellow",
});
const annotation = (): PdfAnnotation => ({
  ...input,
  id: `client:${clientId}`,
  client_id: clientId,
  user_id: "alice",
  status: "pending",
  created_at: "2026-01-01T00:00:00Z",
  updated_at: "2026-01-01T00:00:00Z",
  deleted_at: null,
});
const packet = (index = 0) => {
  const posts = vi.mocked(window.ReactNativeWebView!.postMessage).mock.calls;
  return unwrapPdfReaderMessage(posts[index][0], session) as Record<
    string,
    unknown
  >;
};
const receive = (message: unknown, envelope: PdfReaderSession = session) =>
  window.dispatchEvent(
    new MessageEvent("message", {
      data: wrapPdfReaderMessage(envelope, message),
    }),
  );
const reply = (requestId: unknown, result: unknown) =>
  receive({ type: "PDF_ANNOTATIONS_RESULT", requestId, ok: true, result });
const page = () => ({
  items: [annotation()],
  complete: false,
  next: { order: `client:${clientId}`, id: `client:${clientId}` },
});

beforeEach(() => {
  native.active = true;
  native.session = session;
  window.ReactNativeWebView = { postMessage: vi.fn() };
});
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  delete window.ReactNativeWebView;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("session-bound native annotation client", () => {
  it("retains local list/create/delete across days while fencing scope/session and keeping finite operation deadlines", async () => {
    vi.useFakeTimers();
    const owner: PdfReaderSession = {
      ...session,
      version: 2,
      displayUntil: null,
      admission: "retained-local",
    };
    native.session = owner;
    const client = createNativePdfAnnotationsPort(owner);
    const fetch = vi.fn(),
      open = vi.fn();
    vi.stubGlobal("fetch", fetch);
    vi.stubGlobal("indexedDB", { open });
    await vi.advanceTimersByTimeAsync(3 * 86_400_000);
    const list = client.list(owner.sourceId, revision, { localOnly: true }),
      resolved = vi.fn();
    const result = list.then(resolved);
    expect(packet()).toMatchObject({
      operation: "list",
      options: { localOnly: true },
      expiresAt: Date.now() + 15_000,
    });
    expect(
      JSON.parse(
        vi.mocked(window.ReactNativeWebView!.postMessage).mock.calls[0][0],
      ).version,
    ).toBe(1);
    const response = {
      type: "PDF_ANNOTATIONS_RESULT",
      requestId: packet().requestId,
      ok: true,
      result: page(),
    };
    for (const foreign of [
      { ...owner, scope: "bob" },
      { ...owner, sourceId: "pdf:other:0" },
      { ...owner, id: "old-reader-session-01" },
    ])
      receive(response, foreign);
    await Promise.resolve();
    expect(resolved).not.toHaveBeenCalled();
    receive(response, owner);
    await result;
    expect(resolved).toHaveBeenCalledWith(page());
    await vi.advanceTimersByTimeAsync(2 * 86_400_000);
    const create = client.create(clientId, input);
    expect(packet(1)).toMatchObject({
      operation: "create",
      clientId,
      expiresAt: Date.now() + 15_000,
    });
    reply(packet(1).requestId, annotation());
    expect(await create).toEqual(annotation());
    const remove = client.remove(
      owner.sourceId,
      revision,
      `client:${clientId}`,
    );
    reply(packet(2).requestId, null);
    await remove;
    const timeout = expect(
      client.create(clientId, input),
    ).rejects.toMatchObject({
      code: "storage-unavailable",
    });
    await vi.advanceTimersByTimeAsync(15_001);
    await timeout;
    expect(vi.getTimerCount()).toBe(0);
    native.session = { ...owner, id: "replacement-session-01" };
    await expect(
      client.list(owner.sourceId, revision, { localOnly: true }),
    ).rejects.toThrow("retired");
    expect(fetch).not.toHaveBeenCalled();
    expect(open).not.toHaveBeenCalled();
    client.dispose();
  });

  it("returns one validated page and sends only allowed list options without serializing a signal", async () => {
    const client = createNativePdfAnnotationsPort(session),
      abort = new AbortController();
    const after = { order: "server:1", id: "server:1" };
    const request = client.list(session.sourceId, revision, {
      after,
      localOnly: true,
      refresh: false,
      signal: abort.signal,
    });
    expect(packet()).toMatchObject({
      operation: "list",
      sourceId: session.sourceId,
      revision,
      options: { after, localOnly: true, refresh: false },
    });
    expect(
      (packet().options as Record<string, unknown>).signal,
    ).toBeUndefined();
    reply(packet().requestId, page());
    expect(await request).toEqual(page());
    const remove = client.remove(
      session.sourceId,
      revision,
      `client:${clientId}`,
    );
    expect(packet(1)).toMatchObject({
      operation: "delete",
      id: `client:${clientId}`,
    });
    reply(packet(1).requestId, null);
    await remove;
    client.dispose();
  });

  it("rejects foreign documents and malformed IDs, geometry and cursors before IPC", async () => {
    const client = createNativePdfAnnotationsPort(session);
    await expect(client.list("pdf:other:0", revision)).rejects.toThrow(
      "invalid-data",
    );
    await expect(client.list(session.sourceId, "sha256:bad")).rejects.toThrow(
      "invalid-data",
    );
    await expect(
      client.list(session.sourceId, revision, {
        after: { order: "x".repeat(201), id: "x" },
      }),
    ).rejects.toThrow("invalid-data");
    await expect(
      client.remove(session.sourceId, revision, "client:bad"),
    ).rejects.toThrow("invalid-data");
    await expect(
      client.remove(session.sourceId, revision, 1.5),
    ).rejects.toThrow("invalid-data");
    await expect(
      client.create(clientId, {
        ...input,
        rects: [{ left: 0, top: 0, width: -1, height: 0.1 }],
      }),
    ).rejects.toThrow("invalid-data");
    await expect(
      client.create(clientId, { ...input, source_id: "pdf:other:0" }),
    ).rejects.toThrow("invalid-data");
    expect(window.ReactNativeWebView!.postMessage).not.toHaveBeenCalled();
  });

  it("ignores foreign scope/source/session envelopes and unknown request IDs", async () => {
    const client = createNativePdfAnnotationsPort(session),
      resolve = vi.fn();
    const request = client.list(session.sourceId, revision).then(resolve);
    const response = {
      type: "PDF_ANNOTATIONS_RESULT",
      requestId: packet().requestId,
      ok: true,
      result: page(),
    };
    for (const foreign of [
      { ...session, scope: "bob" },
      { ...session, sourceId: "pdf:other:0" },
      { ...session, id: "other-session-0001" },
    ])
      receive(response, foreign);
    reply(999, page());
    await Promise.resolve();
    expect(resolve).not.toHaveBeenCalled();
    receive(response);
    await request;
    expect(resolve).toHaveBeenCalledWith(page());
  });

  it("validates source/revision, response geometry/IDs, next cursors and result shape", async () => {
    const client = createNativePdfAnnotationsPort(session);
    const invalidPages = [
      { ...page(), items: [{ ...annotation(), source_id: "pdf:other:0" }] },
      {
        ...page(),
        items: [{ ...annotation(), document_revision: otherRevision }],
      },
      { ...page(), items: [{ ...annotation(), id: 0 }] },
      {
        ...page(),
        items: [
          {
            ...annotation(),
            rects: [{ left: 0.9, top: 0, width: 0.3, height: 0.1 }],
          },
        ],
      },
      { ...page(), next: { order: "", id: "x" } },
      { ...page(), complete: "yes" },
      { ...page(), account: "bob" },
    ];
    for (let index = 0; index < invalidPages.length; index++) {
      const request = client.list(session.sourceId, revision),
        failure = expect(request).rejects.toThrow("invalid-data");
      reply(packet(index).requestId, invalidPages[index]);
      await failure;
    }
  });

  it("bounds pending requests and deadlines, cancels signals and rejects late replies", async () => {
    vi.useFakeTimers();
    const client = createNativePdfAnnotationsPort(session);
    const requests = Array.from({ length: 4 }, () =>
      client.list(session.sourceId, revision),
    );
    const failures = requests.map((request) =>
      expect(request).rejects.toThrow("storage-unavailable"),
    );
    await expect(client.list(session.sourceId, revision)).rejects.toThrow(
      "storage-unavailable",
    );
    expect(window.ReactNativeWebView!.postMessage).toHaveBeenCalledTimes(4);
    await vi.advanceTimersByTimeAsync(15_001);
    await Promise.all(failures);
    reply(packet().requestId, page());
    const abort = new AbortController(),
      request = client.list(session.sourceId, revision, {
        signal: abort.signal,
      });
    const failure = expect(request).rejects.toThrow("retired");
    abort.abort();
    await failure;
    reply(packet(4).requestId, page());
    const next = client.list(session.sourceId, revision);
    reply(packet(5).requestId, page());
    expect(await next).toEqual(page());
  });

  it("retires pending requests on scope replacement, pagehide and disposal", async () => {
    const client = createNativePdfAnnotationsPort(session),
      request = client.list(session.sourceId, revision);
    const failure = expect(request).rejects.toThrow("retired");
    native.session = { ...session, id: "replacement-session-0001" };
    native.listeners.forEach((listener) => listener());
    await failure;
    reply(packet().requestId, page());
    await expect(client.list(session.sourceId, revision)).rejects.toThrow(
      "retired",
    );
    expect(native.listeners.size).toBe(0);
    native.session = session;
    const next = createNativePdfAnnotationsPort(session),
      pending = next.list(session.sourceId, revision);
    const hidden = expect(pending).rejects.toThrow("retired");
    window.dispatchEvent(new Event("pagehide"));
    await hidden;
    await expect(next.list(session.sourceId, revision)).rejects.toThrow(
      "retired",
    );
    next.dispose();
  });

  it("preserves a create UUID when the accepted reply is lost and the caller retries", async () => {
    vi.useFakeTimers();
    const client = createNativePdfAnnotationsPort(session);
    const first = client.create(clientId, input),
      timeout = expect(first).rejects.toThrow("storage-unavailable");
    await vi.advanceTimersByTimeAsync(15_001);
    await timeout;
    const retry = client.create(clientId, input);
    expect(packet().clientId).toBe(clientId);
    expect(packet(1).clientId).toBe(clientId);
    expect(packet(1).value).toEqual(packet().value);
    reply(packet().requestId, annotation());
    reply(packet(1).requestId, annotation());
    expect(await retry).toEqual(annotation());
    const wrong = client.create(clientId, input),
      failure = expect(wrong).rejects.toThrow("invalid-data");
    reply(packet(2).requestId, {
      ...annotation(),
      document_revision: otherRevision,
    });
    await failure;
  });

  it("delivers committed-change notifications only to the matching revision and session", () => {
    const client = createNativePdfAnnotationsPort(session),
      changed = vi.fn(),
      other = vi.fn();
    const unsubscribe = client.subscribe(session.sourceId, revision, changed);
    client.subscribe(session.sourceId, otherRevision, other);
    receive(
      { type: "PDF_ANNOTATIONS_CHANGED", revision },
      { ...session, scope: "bob" },
    );
    receive({ type: "PDF_ANNOTATIONS_CHANGED", revision: "sha256:bad" });
    receive({ type: "PDF_ANNOTATIONS_CHANGED", revision, raw: "storage" });
    expect(changed).not.toHaveBeenCalled();
    receive({ type: "PDF_ANNOTATIONS_CHANGED", revision });
    expect(changed).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    unsubscribe();
    receive({ type: "PDF_ANNOTATIONS_CHANGED", revision });
    expect(changed).toHaveBeenCalledTimes(1);
    client.dispose();
    receive({ type: "PDF_ANNOTATIONS_CHANGED", revision: otherRevision });
    expect(other).not.toHaveBeenCalled();
  });

  it("ignores oversized replies and never exposes arbitrary native error text", async () => {
    const client = createNativePdfAnnotationsPort(session);
    const request = client.list(session.sourceId, revision),
      failure = expect(request).rejects.toThrow("invalid-data");
    receive({
      type: "PDF_ANNOTATIONS_RESULT",
      requestId: packet().requestId,
      ok: false,
      code: "private SQL exception",
    });
    await failure;
    const next = client.list(session.sourceId, revision),
      retired = expect(next).rejects.toThrow("retired");
    reply(packet(1).requestId, { raw: "x".repeat(512 * 1024) });
    client.dispose();
    await retired;
  });

  it("does not open a browser database or fall back to network when native storage is absent", async () => {
    const open = vi.fn(),
      fetch = vi.fn();
    vi.stubGlobal("indexedDB", { open });
    vi.stubGlobal("fetch", fetch);
    const client = createNativePdfAnnotationsPort(session);
    const request = client.create(clientId, input),
      failure = expect(request).rejects.toThrow("storage-unavailable");
    receive({
      type: "PDF_ANNOTATIONS_RESULT",
      requestId: packet().requestId,
      ok: false,
      code: "storage-unavailable",
    });
    await failure;
    delete window.ReactNativeWebView;
    await expect(client.list(session.sourceId, revision)).rejects.toThrow(
      "storage-unavailable",
    );
    await expect(client.remove(session.sourceId, revision, 42)).rejects.toThrow(
      "storage-unavailable",
    );
    expect(open).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });
});
