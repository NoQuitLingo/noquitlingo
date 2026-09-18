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
}));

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
  createWebAudiobookFolderSource,
  createWebContentUploadFormData,
  getContentUpload,
  listContentUploads,
  removeContentUploadAsset,
  uploadLearningContentFile,
  uploadLearningContentFileAndWait,
  uploadWebContentSourceAndWait,
  waitForTerminalContentUpload,
} from "./contentUploads";

const accepted = {
  upload_id: "upload-1",
  asset_id: "asset-1",
  content_kind: "reading" as const,
  status: "queued" as const,
  reused: false,
  format: "epub",
  size_bytes: 4,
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
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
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

  it("resumes an audiobook session from committed offsets and reports byte progress", async () => {
    const file = new File(["abcdef"], "chapter.mp3", { type: "audio/mpeg" });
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
    const onSession = vi.fn();
    const onPhase = vi.fn();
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
      uploadWebContentSourceAndWait(file, {
        session: receiving as ContentUploadSession,
        onProgress,
        onSession,
        onPhase,
      }),
    ).resolves.toBe(audiobookReady);

    expect(mocks.sessionCreate).not.toHaveBeenCalled();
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
    expect(onProgress).toHaveBeenNthCalledWith(1, 5, 6);
    expect(onProgress).toHaveBeenNthCalledWith(2, 6, 6);
    expect(onSession).toHaveBeenCalledWith(finalizing);
    expect(onPhase).toHaveBeenCalledWith("uploading");
    expect(onPhase).toHaveBeenCalledWith("checking");
  });

  it("keeps relative paths when one selected folder becomes one audiobook", async () => {
    const track = new File(["abc"], "01.mp3", { type: "audio/mpeg" });
    const cover = new File(["x"], "cover.jpg", { type: "image/jpeg" });
    Object.defineProperty(track, "webkitRelativePath", {
      value: "My Book/disc 1/01.mp3",
    });
    Object.defineProperty(cover, "webkitRelativePath", {
      value: "My Book/cover.jpg",
    });
    const source = createWebAudiobookFolderSource([track, cover]);
    expect(source).not.toBeNull();

    mocks.sessionCreate.mockImplementation(async (payload) =>
      uploadSession({
        input_kind: "folder",
        name: "My Book",
        total_size_bytes: 4,
        file_count: 2,
        files: payload.files.map(
          (
            entry: { relative_path: string; size_bytes: number },
            index: number,
          ) => ({
            file_id: `file-${index + 1}`,
            ordinal: index,
            received_size_bytes: 0,
            ...entry,
          }),
        ),
        max_chunk_bytes: 10,
      }),
    );
    let received = 0;
    mocks.sessionAppendChunk.mockImplementation(
      async ({ fileId, body }: { fileId: string; body: Blob }) => {
        received += body.size;
        return {
          session_id: "session-1",
          file_id: fileId,
          received_size_bytes: body.size,
          session_received_size_bytes: received,
          session_total_size_bytes: 4,
        };
      },
    );
    mocks.sessionComplete.mockResolvedValue(
      uploadSession({ status: "finalizing", received_size_bytes: 4 }),
    );
    mocks.sessionWaitForTerminal.mockResolvedValue(
      uploadSession({
        status: "linked",
        received_size_bytes: 4,
        upload: audiobookReady,
      }),
    );

    await uploadWebContentSourceAndWait(source!);

    expect(mocks.sessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        content_kind: "audiobook",
        input_kind: "folder",
        name: "My Book",
        files: [
          { relative_path: "disc 1/01.mp3", size_bytes: 3 },
          { relative_path: "cover.jpg", size_bytes: 1 },
        ],
      }),
      { signal: undefined },
    );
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
