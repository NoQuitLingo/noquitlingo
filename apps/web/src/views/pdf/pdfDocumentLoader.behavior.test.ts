import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  PDFJS_CANVAS_MAX_AREA_BYTES,
  PDFJS_MAX_IMAGE_PIXELS,
  PDFJS_MOBILE_VERIFIED_FLAT_RANGE_CHUNK_SIZE,
  PDFJS_WASM_URL,
  destroyPdfDocument,
  loadPdfDocument,
} from "./pdfDocumentLoader";

const authMocks = vi.hoisted(() => ({
  getAccessToken: vi.fn(),
}));
const nativeMocks = vi.hoisted(() => ({
  getNativePdfSession: vi.fn(),
  isNativePdfSessionActive: vi.fn(),
}));
const requestMocks = vi.hoisted(() => ({
  authFetch: vi.fn(),
  captureRuntimeGuard: vi.fn(() => () => true),
}));

const mediaUrlMocks = vi.hoisted(() => ({
  buildContentAssetUrl: vi.fn(
    (sourceId: string, assetPath: string) =>
      `/asset/${encodeURIComponent(sourceId)}/${encodeURIComponent(assetPath)}`,
  ),
}));

const pdfjsMocks = vi.hoisted(() => ({
  getDocument: vi.fn(),
  GlobalWorkerOptions: { workerSrc: "" },
}));

vi.mock("../../api/auth", () => authMocks);
vi.mock("../../lib/nativePdfSession", () => nativeMocks);
vi.mock("@noquitlingo/api", () => ({ authService: requestMocks }));
vi.mock("../../utils/mediaUrl", () => mediaUrlMocks);
vi.mock("pdfjs-dist", () => pdfjsMocks);

describe("loadPdfDocument", () => {
  beforeEach(() => {
    authMocks.getAccessToken.mockReset();
    nativeMocks.getNativePdfSession.mockReturnValue(null);
    nativeMocks.isNativePdfSessionActive.mockReturnValue(false);
    requestMocks.authFetch.mockReset();
    mediaUrlMocks.buildContentAssetUrl.mockClear();
    pdfjsMocks.getDocument.mockReset();
    pdfjsMocks.GlobalWorkerOptions.workerSrc = "";
  });

  it("loads the document asset through PDF.js with the active access token", async () => {
    const pdfDocument = { numPages: 3 };
    authMocks.getAccessToken.mockResolvedValue("token-123");
    pdfjsMocks.getDocument.mockReturnValue({
      promise: Promise.resolve(pdfDocument),
    });

    await expect(loadPdfDocument("pdf:item:0", "document")).resolves.toBe(
      pdfDocument,
    );

    expect(mediaUrlMocks.buildContentAssetUrl).toHaveBeenCalledWith(
      "pdf:item:0",
      "document",
    );
    expect(pdfjsMocks.getDocument).toHaveBeenCalledWith({
      url: "/asset/pdf%3Aitem%3A0/document",
      httpHeaders: { Authorization: "Bearer token-123" },
      disableStream: true,
      disableAutoFetch: true,
      wasmUrl: PDFJS_WASM_URL,
      maxImageSize: PDFJS_MAX_IMAGE_PIXELS,
      canvasMaxAreaInBytes: PDFJS_CANVAS_MAX_AREA_BYTES,
    });
  });

  it("enables direct lookup and smaller ranges only for a revision-bound mobile policy", async () => {
    const documentRevision = `sha256:${"a".repeat(64)}`;
    authMocks.getAccessToken.mockResolvedValue("token-123");
    pdfjsMocks.getDocument.mockReturnValue({
      promise: Promise.resolve({ numPages: 12 }),
    });

    await loadPdfDocument("pdf:item:0", "document", {
      documentRevision,
      mobileWebView: true,
      loadPolicy: {
        version: 1,
        mode: "verified_flat_direct",
        page_count: 12,
      },
    });

    expect(mediaUrlMocks.buildContentAssetUrl).toHaveBeenCalledWith(
      "pdf:item:0",
      "document",
      { documentRevision },
    );
    expect(pdfjsMocks.getDocument).toHaveBeenCalledWith({
      url: "/asset/pdf%3Aitem%3A0/document",
      httpHeaders: { Authorization: "Bearer token-123" },
      disableStream: true,
      disableAutoFetch: true,
      noQuitLingoVerifiedFlatPageTree: { pageCount: 12 },
      rangeChunkSize: PDFJS_MOBILE_VERIFIED_FLAT_RANGE_CHUNK_SIZE,
      wasmUrl: PDFJS_WASM_URL,
      maxImageSize: PDFJS_MAX_IMAGE_PIXELS,
      canvasMaxAreaInBytes: PDFJS_CANVAS_MAX_AREA_BYTES,
    });
  });

  it("ignores a trusted policy when the asset is not revision-bound", async () => {
    authMocks.getAccessToken.mockResolvedValue("");
    pdfjsMocks.getDocument.mockReturnValue({
      promise: Promise.resolve({ numPages: 12 }),
    });

    await loadPdfDocument("pdf:item:0", "document", {
      mobileWebView: true,
      loadPolicy: {
        version: 1,
        mode: "verified_flat_direct",
        page_count: 12,
      },
    });

    expect(pdfjsMocks.getDocument).toHaveBeenCalledWith(
      expect.not.objectContaining({
        noQuitLingoVerifiedFlatPageTree: expect.anything(),
        rangeChunkSize: expect.anything(),
      }),
    );
  });

  it.each(["verified", "unversioned", "malformed"])(
    "admits hierarchical lookup only with exact revision and valid proof (%s)",
    async (kind) => {
      authMocks.getAccessToken.mockResolvedValue("token-123");
      pdfjsMocks.getDocument.mockReturnValue({
        promise: Promise.resolve({ numPages: 2 }),
      });
      const root = {
        ref: [2, 0] as [number, number],
        count: 2,
        kids: [
          {
            ref: [3, 0] as [number, number],
            count: 2,
            kids: [
              { ref: [4, 0] as [number, number], count: 1 },
              { ref: [5, 0] as [number, number], count: 1 },
            ],
          },
        ],
      };
      await loadPdfDocument("pdf:item:0", "document", {
        documentRevision:
          kind === "unversioned" ? null : `sha256:${"a".repeat(64)}`,
        mobileWebView: true,
        loadPolicy: {
          version: 2,
          mode: "verified_tree_direct",
          page_count: 2,
          root: { ...root, count: kind === "malformed" ? 1 : 2 },
        },
      });
      const options = pdfjsMocks.getDocument.mock.calls[0][0];
      expect(options.noQuitLingoVerifiedFlatPageTree).toBeUndefined();
      expect(options.rangeChunkSize).toBeUndefined();
      expect(options.noQuitLingoVerifiedPageTree).toEqual(
        kind === "verified" ? { pageCount: 2, root } : undefined,
      );
    },
  );

  it.each([true, false])(
    "uses HEAD capability discovery only for an exact native asset (%s)",
    async (exact) => {
      nativeMocks.getNativePdfSession.mockReturnValue({
        sourceId: "pdf:item:0",
        baseUrl: "https://pdf.test",
      });
      nativeMocks.isNativePdfSessionActive.mockReturnValue(true);
      requestMocks.authFetch.mockResolvedValue(new Response(null));
      pdfjsMocks.getDocument.mockReturnValue({
        promise: Promise.resolve({ numPages: 12 }),
      });
      await loadPdfDocument("pdf:item:0", "document", {
        documentRevision: exact ? `sha256:${"a".repeat(64)}` : null,
        mobileWebView: true,
      });
      const options = pdfjsMocks.getDocument.mock.calls[0][0];
      expect(options.noQuitLingoUseHeadProbe).toBe(exact ? true : undefined);
      const signal = new AbortController().signal;
      const url = "https://pdf.test/asset/pdf%3Aitem%3A0/document";
      await options.noQuitLingoFetch(new URL(url), {
        method: "HEAD",
        signal,
        credentials: "include",
      });
      expect(requestMocks.authFetch).toHaveBeenLastCalledWith(url, {
        method: "HEAD",
        signal,
        credentials: "omit",
      });
    },
  );

  it("delegates native full and Range reads to the scoped HTTP owner without cookies", async () => {
    nativeMocks.getNativePdfSession.mockReturnValue({
      sourceId: "pdf:item:0",
      baseUrl: "https://pdf.test",
    });
    nativeMocks.isNativePdfSessionActive.mockReturnValue(true);
    const response = new Response("PDF bytes");
    requestMocks.authFetch.mockResolvedValue(response);
    const document = { numPages: 12 };
    pdfjsMocks.getDocument.mockReturnValue({
      promise: Promise.resolve(document),
    });

    await expect(loadPdfDocument("pdf:item:0", "document")).resolves.toBe(
      document,
    );
    const options = pdfjsMocks.getDocument.mock.calls[0][0];
    expect(options.httpHeaders).toEqual({});
    expect(authMocks.getAccessToken).not.toHaveBeenCalled();
    const url = new URL("https://pdf.test/asset/pdf%3Aitem%3A0/document");
    for (const range of [null, "bytes=16384-32767"]) {
      const signal = new AbortController().signal;
      const headers = new Headers(range ? { Range: range } : undefined);
      await expect(
        options.noQuitLingoFetch(url, {
          method: "GET",
          headers,
          signal,
          credentials: "include",
        }),
      ).resolves.toBe(response);
      expect(requestMocks.authFetch).toHaveBeenLastCalledWith(url.href, {
        method: "GET",
        headers,
        signal,
        credentials: "omit",
      });
    }
    expect(pdfjsMocks.getDocument).toHaveBeenCalledOnce();
  });

  it.each(["retired", "replaced", "aborted", "foreign-url"])(
    "rejects a %s native byte request before HTTP admission",
    async (reason) => {
      const session = { sourceId: "pdf:item:0", baseUrl: "https://pdf.test" };
      const controller = new AbortController();
      nativeMocks.getNativePdfSession.mockReturnValue(session);
      nativeMocks.isNativePdfSessionActive.mockReturnValue(true);
      pdfjsMocks.getDocument.mockReturnValue({
        promise: Promise.resolve({ numPages: 12 }),
      });
      await loadPdfDocument("pdf:item:0", "document", {
        signal: controller.signal,
      });
      const request = pdfjsMocks.getDocument.mock.calls[0][0].noQuitLingoFetch;
      if (reason === "retired")
        nativeMocks.isNativePdfSessionActive.mockReturnValue(false);
      if (reason === "replaced")
        nativeMocks.getNativePdfSession.mockReturnValue({ ...session });
      if (reason === "aborted") controller.abort();
      const url =
        reason === "foreign-url"
          ? "https://pdf.test/another-document"
          : "https://pdf.test/asset/pdf%3Aitem%3A0/document";
      await expect(request(new URL(url), {})).rejects.toMatchObject({
        name: "AbortError",
      });
      expect(requestMocks.authFetch).not.toHaveBeenCalled();
    },
  );

  it.each(["aborted", "retired", "replaced"])(
    "does not allocate a worker for a native load %s in the same turn",
    async (reason) => {
      const session = { sourceId: "pdf:item:0", baseUrl: "https://pdf.test" };
      const controller = new AbortController();
      nativeMocks.getNativePdfSession.mockReturnValue(session);
      nativeMocks.isNativePdfSessionActive.mockReturnValue(true);
      pdfjsMocks.getDocument.mockReturnValue({
        promise: Promise.resolve({ numPages: 12 }),
        destroy: vi.fn().mockResolvedValue(undefined),
      });

      const pending = loadPdfDocument("pdf:item:0", "document", {
        signal: controller.signal,
      });
      if (reason === "aborted") controller.abort();
      if (reason === "retired")
        nativeMocks.isNativePdfSessionActive.mockReturnValue(false);
      if (reason === "replaced")
        nativeMocks.getNativePdfSession.mockReturnValue({ ...session });

      await expect(pending).rejects.toMatchObject({ name: "AbortError" });
      expect(pdfjsMocks.getDocument).not.toHaveBeenCalled();
      expect(requestMocks.authFetch).not.toHaveBeenCalled();
    },
  );

  it("starts only the surviving native load after a StrictMode cleanup/setup", async () => {
    nativeMocks.getNativePdfSession.mockReturnValue({
      sourceId: "pdf:item:0",
      baseUrl: "https://pdf.test",
    });
    nativeMocks.isNativePdfSessionActive.mockReturnValue(true);
    const document = { numPages: 12 };
    pdfjsMocks.getDocument.mockReturnValue({
      promise: Promise.resolve(document),
      destroy: vi.fn().mockResolvedValue(undefined),
    });
    const controller = new AbortController();
    const retired = loadPdfDocument("pdf:item:0", "document", {
      signal: controller.signal,
    });
    controller.abort();
    const current = loadPdfDocument("pdf:item:0", "document");

    await expect(retired).rejects.toMatchObject({ name: "AbortError" });
    await expect(current).resolves.toBe(document);
    expect(pdfjsMocks.getDocument).toHaveBeenCalledOnce();
  });

  it("rejects a foreign native document before creating a PDF.js task", async () => {
    nativeMocks.getNativePdfSession.mockReturnValue({
      sourceId: "pdf:other:0",
      baseUrl: "https://pdf.test",
    });
    nativeMocks.isNativePdfSessionActive.mockReturnValue(true);
    await expect(
      loadPdfDocument("pdf:item:0", "document"),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(pdfjsMocks.getDocument).not.toHaveBeenCalled();
    expect(requestMocks.authFetch).not.toHaveBeenCalled();
  });

  it("destroys an in-flight PDF.js loading task when the request is aborted", async () => {
    authMocks.getAccessToken.mockResolvedValue("token-123");
    let rejectLoadingTask: ((reason?: unknown) => void) | undefined;
    const loadingPromise = new Promise((_resolve, reject) => {
      rejectLoadingTask = reject;
    });
    const destroy = vi.fn(async () => {
      rejectLoadingTask?.(new Error("loading task destroyed"));
    });
    pdfjsMocks.getDocument.mockReturnValue({
      promise: loadingPromise,
      destroy,
    });
    const abortController = new AbortController();

    const documentPromise = loadPdfDocument("pdf:item:0", "document", {
      signal: abortController.signal,
    });
    await vi.waitFor(() => expect(pdfjsMocks.getDocument).toHaveBeenCalled());
    abortController.abort();

    await expect(documentPromise).rejects.toThrow("loading task destroyed");
    expect(destroy).toHaveBeenCalledOnce();
  });

  it("destroys a loaded PDF.js document proxy on request", async () => {
    const destroy = vi.fn(async () => undefined);

    await destroyPdfDocument({ destroy });

    expect(destroy).toHaveBeenCalledOnce();
  });
});
