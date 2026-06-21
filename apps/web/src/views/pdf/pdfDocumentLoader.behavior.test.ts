import { beforeEach, describe, expect, it, vi } from "vitest";

import { loadPdfDocument } from "./pdfDocumentLoader";

const authMocks = vi.hoisted(() => ({
  getAccessToken: vi.fn(),
}));

const mediaUrlMocks = vi.hoisted(() => ({
  buildContentAssetUrl: vi.fn((sourceId: string, assetPath: string) =>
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
    pdfjsMocks.getDocument.mockReturnValue({ promise: Promise.resolve(pdfDocument) });

    await expect(loadPdfDocument("pdf:item:0", "document")).resolves.toBe(pdfDocument);

    expect(mediaUrlMocks.buildContentAssetUrl).toHaveBeenCalledWith(
      "pdf:item:0",
      "document",
    );
    expect(pdfjsMocks.getDocument).toHaveBeenCalledWith({
      url: "/asset/pdf%3Aitem%3A0/document",
      httpHeaders: { Authorization: "Bearer token-123" },
    });
  });
});
