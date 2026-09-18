import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
  remove: vi.fn(),
  waitForTerminal: vi.fn(),
}));

vi.mock("expo-file-system", () => ({
  File: class ExpoFileMock extends Blob {
    readonly uri: string;

    constructor(uri: string) {
      super([`native:${uri}`], { type: "application/octet-stream" });
      this.uri = uri;
    }
  },
}));

vi.mock("@lumoralingo/api", () => ({
  CONTENT_UPLOAD_FILE_EXTENSIONS: [".epub", ".pdf", ".mobi", ".azw", ".azw3"],
  CONTENT_UPLOAD_FORMATS: ["epub", "pdf", "mobi", "azw", "azw3"],
  CONTENT_UPLOAD_MEDIA_TYPES: [
    "application/epub+zip",
    "application/pdf",
    "application/x-mobipocket-ebook",
    "application/vnd.amazon.ebook",
  ],
  contentUploadsApi: mocks,
  getContentUploadFormatFromFilename: vi.fn(),
  isSupportedContentUploadFilename: vi.fn(),
}));

import {
  MOBILE_CONTENT_UPLOAD_PICKER_MEDIA_TYPES,
  createMobileContentUploadFormData,
  getContentUpload,
  getMobileContentUploadPickerOptions,
  listContentUploads,
  removeContentUploadAsset,
  uploadMobileLearningContent,
  uploadMobileLearningContentAndWait,
  waitForTerminalContentUpload,
  type MobileContentUploadAsset,
} from "./contentUploads";

const asset: MobileContentUploadAsset = {
  uri: "file:///cache/book.azw3",
  name: "Study.AZW3",
  mimeType: "application/octet-stream",
  size: 29,
};

const accepted = {
  upload_id: "upload-1",
  asset_id: "asset-1",
  status: "queued" as const,
  reused: false,
  format: "azw3",
  size_bytes: 29,
  created_at: "2026-09-17T00:00:00Z",
  updated_at: "2026-09-17T00:00:00Z",
};

const ready = { ...accepted, status: "ready" as const, item_id: "book:1" };

describe("Mobile content upload adapter", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("provides multi-document picker options that include generic Android ebooks", () => {
    expect(MOBILE_CONTENT_UPLOAD_PICKER_MEDIA_TYPES).toContain(
      "application/octet-stream",
    );
    expect(getMobileContentUploadPickerOptions()).toEqual({
      type: [
        "application/epub+zip",
        "application/pdf",
        "application/x-mobipocket-ebook",
        "application/vnd.amazon.ebook",
        "application/octet-stream",
      ],
      copyToCacheDirectory: true,
      multiple: true,
    });
  });

  it("wraps a picked URI as an Expo File while preserving its display filename", async () => {
    const formData = createMobileContentUploadFormData(asset);
    const multipartFile = formData.get("file") as File;

    expect([...formData.keys()]).toEqual(["file"]);
    expect(multipartFile).toMatchObject({
      name: "Study.AZW3",
      type: "application/octet-stream",
    });
    await expect(multipartFile.text()).resolves.toBe(
      "native:file:///cache/book.azw3",
    );
  });

  it("uploads with cancellation through the shared account-aware client", async () => {
    const signal = new AbortController().signal;
    mocks.create.mockResolvedValue(accepted);

    await expect(uploadMobileLearningContent(asset, { signal })).resolves.toBe(
      accepted,
    );

    expect(mocks.create).toHaveBeenCalledOnce();
    const [formData, options] = mocks.create.mock.calls[0];
    expect((formData as FormData).get("file")).toMatchObject({
      name: "Study.AZW3",
    });
    expect(options).toEqual({ signal });
  });

  it("continues an accepted upload through terminal status polling", async () => {
    const signal = new AbortController().signal;
    const onUpdate = vi.fn();
    mocks.create.mockResolvedValue(accepted);
    mocks.waitForTerminal.mockResolvedValue(ready);

    await expect(
      uploadMobileLearningContentAndWait(asset, {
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
