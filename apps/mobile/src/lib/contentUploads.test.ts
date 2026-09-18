import type { ContentUploadSession } from "@lumoralingo/api";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
  remove: vi.fn(),
  waitForTerminal: vi.fn(),
  sessionCreate: vi.fn(),
  sessionList: vi.fn(),
  sessionGet: vi.fn(),
  sessionAppendChunk: vi.fn(),
  sessionComplete: vi.fn(),
  sessionCancel: vi.fn(),
  sessionWaitForTerminal: vi.fn(),
  expoFetch: vi.fn(),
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

vi.mock("expo/fetch", () => ({ fetch: mocks.expoFetch }));

vi.mock("@lumoralingo/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lumoralingo/api")>();
  return {
    ...actual,
    contentUploadsApi: {
      create: mocks.create,
      get: mocks.get,
      list: mocks.list,
      remove: mocks.remove,
      waitForTerminal: mocks.waitForTerminal,
      sessions: {
        create: mocks.sessionCreate,
        list: mocks.sessionList,
        get: mocks.sessionGet,
        appendChunk: mocks.sessionAppendChunk,
        complete: mocks.sessionComplete,
        cancel: mocks.sessionCancel,
        waitForTerminal: mocks.sessionWaitForTerminal,
      },
    },
  };
});

import {
  MOBILE_CONTENT_UPLOAD_PICKER_MEDIA_TYPES,
  createMobileContentUploadFormData,
  getContentUpload,
  getMobileContentUploadPickerOptions,
  listContentUploads,
  createMobileContentUploadSource,
  removeContentUploadAsset,
  uploadMobileContentSourceAndWait,
  uploadMobileLearningContent,
  uploadMobileLearningContentAndWait,
  waitForTerminalContentUpload,
  type MobileContentUploadAsset,
  type MobileContentUploadSource,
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
  content_kind: "reading" as const,
  status: "queued" as const,
  reused: false,
  format: "azw3",
  size_bytes: 29,
  created_at: "2026-09-17T00:00:00Z",
  updated_at: "2026-09-17T00:00:00Z",
};

const ready = { ...accepted, status: "ready" as const, item_id: "book:1" };
const audiobookReady = {
  ...ready,
  content_kind: "audiobook" as const,
  format: "mp3",
  item_id: "managed-book",
};

function uploadSession(
  overrides: Partial<ContentUploadSession> = {},
): ContentUploadSession {
  return {
    session_id: "session-1",
    content_kind: "audiobook",
    input_kind: "file",
    name: "chapter.mp3",
    status: "receiving",
    total_size_bytes: 6,
    received_size_bytes: 0,
    file_count: 1,
    files: [
      {
        file_id: "file-1",
        ordinal: 0,
        relative_path: "chapter.mp3",
        size_bytes: 6,
        received_size_bytes: 0,
      },
    ],
    max_chunk_bytes: 3,
    expires_at: "2026-09-17T12:00:00Z",
    upload: null,
    error: null,
    created_at: "2026-09-17T00:00:00Z",
    updated_at: "2026-09-17T00:00:00Z",
    ...overrides,
  };
}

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
        "audio/mpeg",
        "audio/mp4",
        "audio/wav",
        "application/zip",
        "application/octet-stream",
      ],
      copyToCacheDirectory: false,
      multiple: true,
    });
  });

  it("wraps a picked URI as an Expo File while preserving its display filename", async () => {
    const formData = await createMobileContentUploadFormData(asset);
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

  it("streams bounded audiobook chunks from the picked file and resumes committed bytes", async () => {
    const pickedFile = new File(["abcdef"], "chapter.mp3", {
      type: "audio/mpeg",
    });
    const audioAsset: MobileContentUploadAsset = {
      file: pickedFile,
      uri: "file:///picked/chapter.mp3",
      name: "chapter.mp3",
      mimeType: "audio/mpeg",
      size: 6,
    };
    const source = createMobileContentUploadSource(audioAsset);
    const receiving = uploadSession({
      received_size_bytes: 2,
      files: [
        {
          file_id: "file-1",
          ordinal: 0,
          relative_path: "chapter.mp3",
          size_bytes: 6,
          received_size_bytes: 2,
        },
      ],
    });
    const finalizing = uploadSession({
      status: "finalizing",
      received_size_bytes: 6,
    });
    const linked = uploadSession({
      status: "linked",
      received_size_bytes: 6,
      upload: audiobookReady,
    });
    const onProgress = vi.fn();
    mocks.sessionAppendChunk.mockImplementation(
      async ({ offset, body }: { offset: number; body: Blob }) => ({
        session_id: "session-1",
        file_id: "file-1",
        received_size_bytes: offset + body.size,
        session_received_size_bytes: offset + body.size,
        session_total_size_bytes: 6,
      }),
    );
    mocks.sessionComplete.mockResolvedValue(finalizing);
    mocks.sessionWaitForTerminal.mockResolvedValue(linked);

    await expect(
      uploadMobileContentSourceAndWait(source, {
        session: receiving,
        onProgress,
      }),
    ).resolves.toBe(audiobookReady);

    expect(source).toMatchObject({
      contentKind: "audiobook",
      inputKind: "file",
      totalSizeBytes: 6,
    });
    expect(
      mocks.sessionAppendChunk.mock.calls.map(([request]) => request.offset),
    ).toEqual([2, 5]);
    await expect(
      Promise.all(
        mocks.sessionAppendChunk.mock.calls.map(([request]) =>
          (request.body as Blob).text(),
        ),
      ),
    ).resolves.toEqual(["cde", "f"]);
    expect(
      mocks.sessionAppendChunk.mock.calls[0]?.[0].fetchImplementation,
    ).toEqual(expect.any(Function));
    expect(onProgress).toHaveBeenNthCalledWith(1, 5, 6);
    expect(onProgress).toHaveBeenNthCalledWith(2, 6, 6);
  });

  it("continues finalization after restart without reopening source bytes", async () => {
    const finalizing = uploadSession({
      status: "finalizing",
      received_size_bytes: 6,
    });
    const linked = uploadSession({
      status: "linked",
      received_size_bytes: 6,
      upload: audiobookReady,
    });
    mocks.sessionWaitForTerminal.mockResolvedValue(linked);
    const recoveredSource = {
      name: "chapter.mp3",
      contentKind: "audiobook",
      inputKind: "file",
      totalSizeBytes: 6,
    } as unknown as MobileContentUploadSource;

    await expect(
      uploadMobileContentSourceAndWait(recoveredSource, {
        session: finalizing,
      }),
    ).resolves.toBe(audiobookReady);

    expect(mocks.sessionAppendChunk).not.toHaveBeenCalled();
    expect(mocks.sessionComplete).not.toHaveBeenCalled();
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
