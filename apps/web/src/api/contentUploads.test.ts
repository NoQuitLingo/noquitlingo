import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
  remove: vi.fn(),
  waitForTerminal: vi.fn(),
}));

vi.mock("@lumoralingo/api", () => ({
  CONTENT_UPLOAD_ACCEPT:
    ".epub,.pdf,.mobi,.azw,.azw3,application/epub+zip,application/pdf",
  CONTENT_UPLOAD_FILE_EXTENSIONS: [".epub", ".pdf", ".mobi", ".azw", ".azw3"],
  CONTENT_UPLOAD_FORMATS: ["epub", "pdf", "mobi", "azw", "azw3"],
  CONTENT_UPLOAD_MEDIA_TYPES: ["application/epub+zip", "application/pdf"],
  contentUploadsApi: mocks,
  getContentUploadFormatFromFilename: vi.fn(),
  isSupportedContentUploadFilename: vi.fn(),
}));

import {
  createWebContentUploadFormData,
  getContentUpload,
  listContentUploads,
  removeContentUploadAsset,
  uploadLearningContentFile,
  uploadLearningContentFileAndWait,
  waitForTerminalContentUpload,
} from "./contentUploads";

const accepted = {
  upload_id: "upload-1",
  asset_id: "asset-1",
  status: "queued" as const,
  reused: false,
  format: "epub",
  size_bytes: 4,
  created_at: "2026-09-17T00:00:00Z",
  updated_at: "2026-09-17T00:00:00Z",
};

const ready = { ...accepted, status: "ready" as const, item_id: "book:1" };

describe("Web/Desktop content upload adapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("preserves the browser File bytes and original filename in one multipart field", async () => {
    const file = new File(["book"], "Study.EPUB", {
      type: "application/epub+zip",
    });

    const formData = createWebContentUploadFormData(file);
    const multipartFile = formData.get("file") as File;

    expect([...formData.keys()]).toEqual(["file"]);
    expect(multipartFile).toMatchObject({
      name: "Study.EPUB",
      size: 4,
      type: "application/epub+zip",
    });
    await expect(multipartFile.text()).resolves.toBe("book");
  });

  it("uploads with cancellation through the shared account-aware client", async () => {
    const file = new File(["book"], "book.epub");
    const signal = new AbortController().signal;
    mocks.create.mockResolvedValue(accepted);

    await expect(uploadLearningContentFile(file, { signal })).resolves.toBe(
      accepted,
    );

    expect(mocks.create).toHaveBeenCalledOnce();
    const [formData, options] = mocks.create.mock.calls[0];
    expect((formData as FormData).get("file")).toMatchObject({
      name: "book.epub",
      size: 4,
    });
    expect(options).toEqual({ signal });
  });

  it("continues an accepted upload through terminal status polling", async () => {
    const file = new File(["book"], "book.epub");
    const signal = new AbortController().signal;
    const onUpdate = vi.fn();
    mocks.create.mockResolvedValue(accepted);
    mocks.waitForTerminal.mockResolvedValue(ready);

    await expect(
      uploadLearningContentFileAndWait(file, {
        signal,
        pollIntervalMs: 25,
        timeoutMs: 500,
        onUpdate,
      }),
    ).resolves.toBe(ready);

    expect(mocks.create).toHaveBeenCalledWith(expect.any(FormData), { signal });
    expect(mocks.waitForTerminal).toHaveBeenCalledWith(accepted, {
      signal,
      pollIntervalMs: 25,
      timeoutMs: 500,
      onUpdate,
    });
  });

  it("exposes status, history, removal, and standalone polling without UI state", async () => {
    const signal = new AbortController().signal;
    await getContentUpload("upload-1", { signal });
    await listContentUploads({ limit: 12, cursor: "next", signal });
    await removeContentUploadAsset("asset-1", { signal });
    await waitForTerminalContentUpload(accepted, { signal });

    expect(mocks.get).toHaveBeenCalledWith("upload-1", { signal });
    expect(mocks.list).toHaveBeenCalledWith({
      limit: 12,
      cursor: "next",
      signal,
    });
    expect(mocks.remove).toHaveBeenCalledWith("asset-1", { signal });
    expect(mocks.waitForTerminal).toHaveBeenCalledWith(accepted, { signal });
  });
});
