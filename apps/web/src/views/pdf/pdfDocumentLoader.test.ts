import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  epoch: 0,
  native: null as null | { sourceId: string; baseUrl: string },
  nativeActive: false,
  listeners: new Set<() => void>(),
  authFetch: vi.fn(),
  getAccessToken: vi.fn(),
  getDocument: vi.fn(),
  createWorker: vi.fn(),
  buildContentAssetUrl: vi.fn(() => "https://backend.test/ordinary-asset"),
  resolveBackendResourceUrl: vi.fn(
    (relative: string) => `https://backend.test${relative}`,
  ),
  subscribe: vi.fn((listener: () => void) => {
    mocks.listeners.add(listener);
    return () => {
      mocks.listeners.delete(listener);
    };
  }),
  captureRuntimeGuard: vi.fn(() => {
    const captured = mocks.epoch;
    return () => captured === mocks.epoch;
  }),
}));
vi.mock("pdfjs-dist", () => ({
  getDocument: mocks.getDocument,
  GlobalWorkerOptions: { workerSrc: "" },
  PDFWorker: { create: mocks.createWorker },
}));
vi.mock("../../api/auth", () => ({
  getAccessToken: mocks.getAccessToken,
  subscribeAuthSessionScope: mocks.subscribe,
}));
vi.mock("@noquitlingo/api", () => ({
  authService: {
    authFetch: mocks.authFetch,
    captureRuntimeGuard: mocks.captureRuntimeGuard,
  },
}));
vi.mock("../../lib/nativePdfSession", () => ({
  getNativePdfSession: () => mocks.native,
  isNativePdfSessionActive: () => mocks.nativeActive,
  subscribeNativePdfSession: mocks.subscribe,
}));
vi.mock("../../utils/mediaUrl", () => ({
  buildContentAssetUrl: mocks.buildContentAssetUrl,
  resolveBackendResourceUrl: mocks.resolveBackendResourceUrl,
}));

import { destroyPdfDocument, loadPdfDocument } from "./pdfDocumentLoader";

const revision = `sha256:${"a".repeat(64)}`;
const validator = "b".repeat(64);
const hint = `/api/content/delivery/pdf/17?${new URLSearchParams({ revision })}`;
const expected = `https://backend.test${hint}`;
const server = `/api/content/delivery/read/pdf-document/17/document?${new URLSearchParams({ revision, validator })}`;
const options = () =>
  mocks.getDocument.mock.calls.at(-1)![0] as {
    url: string;
    noQuitLingoFetch: typeof fetch;
    noQuitLingoUseHeadProbe?: boolean;
    httpHeaders: Record<string, string>;
  };
function pdf(head = false, range = false) {
  return new Response(head ? null : new Uint8Array(range ? 4 : 10), {
    status: range ? 206 : 200,
    headers: {
      "Content-Type": "application/pdf",
      "Content-Length": range ? "4" : "10",
      ETag: `"${validator}"`,
      "Cache-Control": "private, no-store",
      "Accept-Ranges": "bytes",
      ...(range ? { "Content-Range": "bytes 2-5/10" } : {}),
    },
  });
}
function json(value: unknown, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      "Content-Type":
        status === 200
          ? "application/vnd.noquitlingo.delivery+json"
          : "application/json",
      "Cache-Control": "private, no-store",
    },
  });
}
function descriptor() {
  return json({
    version: 1,
    selection: {
      kind: "pdf-document",
      item_id: 17,
      variant: "document",
      revision,
    },
    validator,
    read: {
      url: "https://edge.test/v1/read",
      authorization: "capability",
      capability: "test-grant",
      expires_at: Math.floor(Date.now() / 1000) + 120,
    },
    server: {
      url: server,
      authorization: "session",
      capability: null,
      expires_at: null,
    },
  });
}
const documents: Array<{ destroy: () => Promise<void> }> = [];
beforeEach(() => {
  vi.clearAllMocks();
  mocks.listeners.clear();
  mocks.native = null;
  mocks.nativeActive = false;
  mocks.epoch = 0;
  mocks.authFetch.mockReset();
  mocks.getAccessToken.mockReset().mockResolvedValue("browser-token");
  mocks.getDocument.mockReset();
  mocks.getDocument.mockImplementation(() => {
    const document = {
      numPages: 1,
      destroy: vi.fn().mockResolvedValue(undefined),
    };
    documents.push(document);
    return {
      promise: Promise.resolve(document),
      destroy: vi.fn().mockResolvedValue(undefined),
    };
  });
});
afterEach(async () => {
  for (const doc of documents.splice(0)) await doc.destroy();
  vi.unstubAllGlobals();
});

describe("packaged Android PDF worker", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("MODE", "native-pdf");
    vi.doMock("./pdfWorkerCompat.mjs?worker&url", () => ({ default: "" }));
    mocks.native = { sourceId: "pdf:book:0", baseUrl: "https://backend.test" };
    mocks.nativeActive = true;
  });

  afterEach(() => {
    vi.doUnmock("./pdfWorkerCompat.mjs?worker&url");
    vi.unstubAllEnvs();
  });

  it("shares the admitted port across document retries and closes it on retirement", async () => {
    const port = { terminate: vi.fn() };
    const worker = { destroy: vi.fn() };
    mocks.createWorker.mockReturnValue(worker);
    vi.stubGlobal("window", { noQuitLingoPdfWorker: Promise.resolve(port) });
    const { loadPdfDocument: load } = await import("./pdfDocumentLoader");
    for (let i = 0; i < 2; i++) {
      await load("pdf:book:0", "document", {
        documentRevision: revision,
        deliveryUrl: hint,
      });
      expect(options()).toMatchObject({
        worker,
        url: "https://backend.test/ordinary-asset",
        noQuitLingoUseHeadProbe: true,
        useWorkerFetch: true,
      });
    }
    expect(mocks.createWorker).toHaveBeenCalledExactlyOnceWith({ port });
    mocks.nativeActive = false;
    mocks.listeners.forEach((notify) => notify());
    expect(worker.destroy).toHaveBeenCalledOnce();
    expect(port.terminate).toHaveBeenCalledOnce();
    expect(mocks.listeners.size).toBe(0);
  });

  it("rejects a late ready message from a retired session before requesting bytes", async () => {
    const port = { terminate: vi.fn() };
    let ready!: (value: typeof port) => void;
    vi.stubGlobal("window", {
      noQuitLingoPdfWorker: new Promise<typeof port>(
        (resolve) => (ready = resolve),
      ),
    });
    const { loadPdfDocument: load } = await import("./pdfDocumentLoader");
    const loading = load("pdf:book:0", "document");
    await Promise.resolve();
    mocks.nativeActive = false;
    ready(port);
    await expect(loading).rejects.toMatchObject({ name: "AbortError" });
    expect(port.terminate).toHaveBeenCalledOnce();
    expect(mocks.getDocument).not.toHaveBeenCalled();
  });

  it("fails closed instead of creating a replacement worker on startup failure", async () => {
    vi.stubGlobal("window", { noQuitLingoPdfWorker: Promise.resolve(null) });
    const { loadPdfDocument: load } = await import("./pdfDocumentLoader");
    await expect(load("pdf:book:0", "document")).rejects.toThrow(
      "Packaged PDF worker unavailable",
    );
    expect(mocks.getDocument).not.toHaveBeenCalled();
  });
});

describe("PDF.js optional delivery", () => {
  it.each([
    undefined,
    null,
    "https://edge.test/v1/read",
    `${hint}&token=secret`,
  ])(
    "keeps absent/invalid hints on the existing browser path",
    async (deliveryUrl) => {
      await loadPdfDocument("pdf:book:0", "document", {
        documentRevision: revision,
        deliveryUrl,
      });
      expect(options().url).toBe("https://backend.test/ordinary-asset");
      expect(options().httpHeaders).toEqual({
        Authorization: "Bearer browser-token",
      });
      expect(options().noQuitLingoFetch).toBeUndefined();
      expect(mocks.resolveBackendResourceUrl).not.toHaveBeenCalled();
    },
  );

  it("uses the account-bound transport for Desktop ranges without putting its bearer in the asset URL", async () => {
    vi.stubGlobal("window", { noQuitLingoDesktop: { bindBackend: vi.fn() } });
    await loadPdfDocument("pdf:book:0", "document");
    expect(mocks.buildContentAssetUrl).toHaveBeenCalledWith(
      "pdf:book:0",
      "document",
      expect.objectContaining({ accessTokenFallback: "never" }),
    );
    expect(mocks.getAccessToken).not.toHaveBeenCalled();
    const headers = { Range: "bytes=2-5" };
    await options().noQuitLingoFetch(options().url, { headers });
    expect(mocks.authFetch).toHaveBeenCalledWith(options().url, {
      headers,
      credentials: "omit",
    });
    mocks.epoch++;
    await expect(
      options().noQuitLingoFetch(options().url, {}),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  it("captures browser runtime before token await, rejecting A-B-A before worker creation", async () => {
    let resolve!: (value: string) => void;
    mocks.getAccessToken.mockImplementation(
      () =>
        new Promise((done) => {
          resolve = done;
        }),
    );
    const pending = loadPdfDocument("pdf:book:0", "document");
    expect(mocks.captureRuntimeGuard).toHaveBeenCalledOnce();
    mocks.epoch += 2;
    resolve("old-token");
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(mocks.getDocument).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "opts into exact delivery with fresh backend auth (native=%s)",
    async (native) => {
      if (native) {
        mocks.native = {
          sourceId: "pdf:book:0",
          baseUrl: "https://backend.test",
        };
        mocks.nativeActive = true;
      }
      mocks.authFetch
        .mockResolvedValueOnce(pdf(true))
        .mockResolvedValueOnce(descriptor());
      const edge = vi.fn().mockResolvedValueOnce(pdf(false, true));
      vi.stubGlobal("fetch", edge);
      const doc = await loadPdfDocument("pdf:book:0", "document", {
        documentRevision: revision,
        deliveryUrl: hint,
      });
      expect(options().url).toBe(expected);
      expect(options().httpHeaders).toEqual({});
      expect(options().noQuitLingoUseHeadProbe).toBe(native ? true : undefined);
      expect(mocks.getAccessToken).not.toHaveBeenCalled();
      expect(mocks.buildContentAssetUrl).not.toHaveBeenCalled();
      expect(mocks.resolveBackendResourceUrl).toHaveBeenCalledWith(hint, {
        accessTokenFallback: "never",
      });
      const request = options().noQuitLingoFetch;
      const head = await request(new URL(expected), { method: "HEAD" });
      expect(head.status).toBe(200);
      expect(edge).not.toHaveBeenCalled();
      expect(
        new Headers(mocks.authFetch.mock.calls[0][1].headers).has(
          "X-NoQuitLingo-Accept-Delivery",
        ),
      ).toBe(false);
      const range = await request(new URL(expected), {
        method: "GET",
        headers: {
          Range: "bytes=2-5",
          "If-Range": `"${validator}"`,
          Authorization: "never-edge",
          Cookie: "never-edge",
        },
        credentials: "include",
      });
      expect(range.status).toBe(206);
      expect(range.url).toBe(head.url);
      expect(new Uint8Array(await range.arrayBuffer())).toHaveLength(4);
      expect(mocks.authFetch.mock.calls[1][0]).toBe(expected);
      expect(mocks.authFetch.mock.calls[1][1]).toMatchObject({
        credentials: "omit",
        cache: "no-store",
        redirect: "manual",
      });
      expect(
        new Headers(mocks.authFetch.mock.calls[1][1].headers).get(
          "X-NoQuitLingo-Accept-Delivery",
        ),
      ).toBe("v3");
      const edgeInit = edge.mock.calls[0][1];
      expect(edge.mock.calls[0][0]).toBe("https://edge.test/v1/read");
      expect(edgeInit).toMatchObject({
        credentials: "omit",
        redirect: "manual",
        cache: "no-store",
        referrer: "",
      });
      expect(Object.fromEntries(new Headers(edgeInit.headers))).toEqual({
        range: "bytes=2-5",
        "if-range": `"${validator}"`,
        "x-noquitlingo-delivery-capability": "test-grant",
      });
      await destroyPdfDocument(doc);
      expect(mocks.listeners.size).toBe(0);
      await expect(request(expected, {})).rejects.toMatchObject({
        name: "AbortError",
      });
    },
  );

  it("re-enters AuthService for each pinned server range rather than retaining session headers", async () => {
    mocks.authFetch
      .mockResolvedValueOnce(descriptor())
      .mockImplementation(async () => pdf(false, true));
    const edge = vi.fn().mockResolvedValueOnce(
      json(
        {
          version: 1,
          error: {
            code: "capacity_exceeded",
            category: "capacity",
            recovery: "fallback",
          },
        },
        503,
      ),
    );
    vi.stubGlobal("fetch", edge);
    await loadPdfDocument("pdf:book:0", "document", {
      documentRevision: revision,
      deliveryUrl: hint,
    });
    for (let i = 0; i < 2; i++) {
      const response = await options().noQuitLingoFetch(expected, {
        headers: { Range: "bytes=2-5" },
      });
      await response.body!.cancel();
    }
    expect(mocks.authFetch.mock.calls.map(([url]) => url)).toEqual([
      expected,
      `https://backend.test${server}`,
      `https://backend.test${server}`,
    ]);
    expect(edge).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "retains the StrictMode yield with delivery (native=%s)",
    async (native) => {
      if (native) {
        mocks.native = {
          sourceId: "pdf:book:0",
          baseUrl: "https://backend.test",
        };
        mocks.nativeActive = true;
      }
      const controller = new AbortController();
      const pending = loadPdfDocument("pdf:book:0", "document", {
        documentRevision: revision,
        deliveryUrl: hint,
        signal: controller.signal,
      });
      controller.abort();
      const surviving = loadPdfDocument("pdf:book:0", "document", {
        documentRevision: revision,
        deliveryUrl: hint,
      });
      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      await surviving;
      expect(mocks.getDocument).toHaveBeenCalledOnce();
      expect(mocks.authFetch).not.toHaveBeenCalled();
    },
  );

  it.each([
    "browser-A-B-A",
    "native-retire",
    "document-abort",
    "document-destroy",
  ])("cancels active managed bodies on %s", async (kind) => {
    if (kind === "native-retire") {
      mocks.native = {
        sourceId: "pdf:book:0",
        baseUrl: "https://backend.test",
      };
      mocks.nativeActive = true;
    }
    const controller = new AbortController();
    const cancel = vi.fn();
    const source = pdf();
    mocks.authFetch.mockResolvedValueOnce(descriptor());
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValueOnce(
        new Response(new ReadableStream({ cancel }, { highWaterMark: 0 }), {
          headers: source.headers,
        }),
      ),
    );
    const doc = await loadPdfDocument("pdf:book:0", "document", {
      documentRevision: revision,
      deliveryUrl: hint,
      signal: controller.signal,
    });
    const response = await options().noQuitLingoFetch(expected, {});
    const reader = response.body!.getReader();
    const reading = reader.read();
    if (kind === "browser-A-B-A") {
      mocks.epoch += 2;
      mocks.listeners.forEach((listener) => listener());
    }
    if (kind === "native-retire") {
      mocks.nativeActive = false;
      mocks.listeners.forEach((listener) => listener());
    }
    if (kind === "document-abort") controller.abort();
    if (kind === "document-destroy") await destroyPdfDocument(doc);
    await expect(reading).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(mocks.listeners.size).toBe(0);
  });

  it("preserves terminal denial status through PDF.js error wrapping and destroys the failed task", async () => {
    const destroy = vi.fn().mockResolvedValue(undefined);
    mocks.authFetch.mockResolvedValueOnce(
      new Response("private backend detail", { status: 403 }),
    );
    mocks.getDocument.mockImplementationOnce(({ noQuitLingoFetch, url }) => ({
      promise: noQuitLingoFetch(url, {}).catch(() => {
        throw new Error("PDF.js wrapped failure");
      }),
      destroy,
    }));
    await expect(
      loadPdfDocument("pdf:book:0", "document", {
        documentRevision: revision,
        deliveryUrl: hint,
      }),
    ).rejects.toMatchObject({
      name: "PdfDeliveryError",
      status: 403,
      message: "PDF delivery unavailable.",
    });
    expect(destroy).toHaveBeenCalledOnce();
    expect(mocks.authFetch).toHaveBeenCalledOnce();
    expect(mocks.listeners.size).toBe(0);
  });

  it("refuses any URL other than this PDF.js document", async () => {
    await loadPdfDocument("pdf:book:0", "document", {
      documentRevision: revision,
      deliveryUrl: hint,
    });
    await expect(
      options().noQuitLingoFetch("https://edge.test/v1/read", {}),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(mocks.authFetch).not.toHaveBeenCalled();
  });

  it("cancels late edge headers across A-B-A even when an adapter ignores abort", async () => {
    mocks.authFetch.mockResolvedValueOnce(descriptor());
    let release!: (r: Response) => void;
    const edge = vi.fn(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    vi.stubGlobal("fetch", edge);
    await loadPdfDocument("pdf:book:0", "document", {
      documentRevision: revision,
      deliveryUrl: hint,
    });
    const pending = options().noQuitLingoFetch(expected, {});
    await vi.waitFor(() => expect(edge).toHaveBeenCalledOnce());
    mocks.epoch += 2;
    const cancel = vi.fn();
    release(
      new Response(new ReadableStream({ cancel }), { headers: pdf().headers }),
    );
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    expect(cancel).toHaveBeenCalledOnce();
    expect(mocks.authFetch).toHaveBeenCalledOnce();
  });
});
