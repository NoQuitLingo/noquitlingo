import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  PDFJS_CANVAS_MAX_AREA_BYTES,
  PDFJS_MAX_IMAGE_PIXELS,
  PDFJS_MOBILE_VERIFIED_FLAT_RANGE_CHUNK_SIZE,
  destroyPdfDocument,
  loadPdfDocument,
} from "./pdfDocumentLoader";

const authMocks = vi.hoisted(() => ({
  getAccessToken: vi.fn(),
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
vi.mock("../../utils/mediaUrl", () => mediaUrlMocks);
vi.mock("pdfjs-dist", () => pdfjsMocks);

describe("loadPdfDocument", () => {
  beforeEach(() => {
    authMocks.getAccessToken.mockReset();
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
      lumoraVerifiedFlatPageTree: { pageCount: 12 },
      rangeChunkSize: PDFJS_MOBILE_VERIFIED_FLAT_RANGE_CHUNK_SIZE,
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
        lumoraVerifiedFlatPageTree: expect.anything(),
        rangeChunkSize: expect.anything(),
      }),
    );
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
