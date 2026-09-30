import { authService, type ContentUploadSession } from "@lumoralingo/api";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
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
  createWebContentUploadSource,
  getContentUpload,
  listContentUploads,
  uploadLearningContentFile,
  uploadLearningContentFileAndWait,
  uploadWebContentSourceAndWait,
  waitForTerminalContentUpload,
  type WebContentUploadSource,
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

function comicSession(
  name: string,
  overrides: Partial<ContentUploadSession> = {},
): ContentUploadSession {
  return uploadSession({
    content_kind: "comic",
    name,
    files: [
      {
        file_id: "file-1",
        ordinal: 0,
        relative_path: name,
        size_bytes: 6,
        received_size_bytes: 0,
      },
    ],
    ...overrides,
  });
}

function mockChunks(): void {
  mocks.sessionAppendChunk.mockImplementation(
    async ({ offset, body }: { offset: number; body: Blob }) => ({
      file_id: "file-1",
      received_size_bytes: offset + body.size,
      session_received_size_bytes: offset + body.size,
      session_total_size_bytes: 6,
    }),
  );
}

function expectNoWrites(): void {
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.sessionCreate).not.toHaveBeenCalled();
  expect(mocks.sessionAppendChunk).not.toHaveBeenCalled();
  expect(mocks.sessionComplete).not.toHaveBeenCalled();
}

describe("Web/Desktop content upload adapter", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
    vi.spyOn(authService, "captureRuntimeGuard").mockReturnValue(() => true);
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
    mocks.sessionGet.mockResolvedValue(receiving);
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

  it("retains EPUB/ZIP defaults and accepts explicit overlapping destinations", () => {
    const epub = new File(["abcdef"], "book.epub");
    const zip = new File(["abcdef"], "book.zip");
    expect(createWebContentUploadSource(epub)).toBe(epub);
    expect(createWebContentUploadSource(epub, "reading")).toBe(epub);
    expect(createWebContentUploadSource(zip)).toMatchObject({
      contentKind: "audiobook",
      inputKind: "zip",
    });
    expect(createWebContentUploadSource(zip, "audiobook")).toMatchObject({
      contentKind: "audiobook",
      inputKind: "zip",
    });
    for (const file of [epub, zip]) {
      expect(createWebContentUploadSource(file, "comic")).toEqual({
        name: file.name,
        file,
        totalSizeBytes: 6,
        contentKind: "comic",
        inputKind: "file",
      });
    }
    for (const extension of ["cbz", "cbr", "rar"]) {
      expect(
        createWebContentUploadSource(new File(["abcdef"], `book.${extension}`)),
      ).toMatchObject({ contentKind: "comic", inputKind: "file" });
    }
  });

  it.each([
    ["book.epub", "audiobook"],
    ["book.zip", "reading"],
    ["book.pdf", "comic"],
    ["book.7z", "comic"],
    ["book.mp3", "comic"],
    ["book.cbz", "reading"],
    ["book.cbr", "audiobook"],
  ] as const)(
    "rejects %s for %s rather than rerouting",
    (name, destination) => {
      expect(() =>
        createWebContentUploadSource(new File(["abcdef"], name), destination),
      ).toThrow(
        expect.objectContaining({
          code: "content_upload.unsupported_format",
          retryable: false,
        }),
      );
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.sessionCreate).not.toHaveBeenCalled();
    },
  );

  it.each(["cbz", "cbr", "rar", "zip", "epub"])(
    "creates and streams %s as one Comic file session",
    async (format) => {
      const file = new File(["abcdef"], `book.${format}`);
      const receiving = comicSession(file.name);
      const finalizing = { ...receiving, status: "finalizing" as const };
      const comicReady = { ...ready, content_kind: "comic" as const, format };
      const linked = {
        ...receiving,
        status: "linked" as const,
        upload: comicReady,
      };
      const signal = new AbortController().signal;
      const onSession = vi.fn();
      const onProgress = vi.fn();
      const onPhase = vi.fn();
      mocks.sessionCreate.mockResolvedValue(receiving);
      mockChunks();
      mocks.sessionComplete.mockResolvedValue(finalizing);
      mocks.sessionWaitForTerminal.mockImplementation(
        async (_session, options) => {
          options.onUpdate({
            ...linked,
            upload: { ...comicReady, status: "indexing" },
          });
          return linked;
        },
      );
      await expect(
        uploadWebContentSourceAndWait(
          createWebContentUploadSource(file, "comic"),
          {
            signal,
            pollIntervalMs: 5,
            timeoutMs: 500,
            mutationNotification: "none",
            onSession,
            onProgress,
            onPhase,
          },
        ),
      ).resolves.toBe(comicReady);
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.sessionCreate).toHaveBeenCalledExactlyOnceWith(
        {
          content_kind: "comic",
          input_kind: "file",
          name: file.name,
          files: [{ relative_path: file.name, size_bytes: 6 }],
        },
        { signal },
      );
      expect(
        mocks.sessionAppendChunk.mock.calls.map(([request]) => request.offset),
      ).toEqual([0, 3]);
      await expect(
        Promise.all(
          mocks.sessionAppendChunk.mock.calls.map(([request]) =>
            request.body.text(),
          ),
        ),
      ).resolves.toEqual(["abc", "def"]);
      expect(
        mocks.sessionAppendChunk.mock.calls.every(
          ([request]) => request.signal === signal,
        ),
      ).toBe(true);
      expect(onProgress.mock.calls).toEqual([
        [3, 6],
        [6, 6],
      ]);
      expect(onSession).toHaveBeenCalledWith(finalizing);
      expect(onPhase.mock.calls).toEqual([
        ["uploading"],
        ["checking"],
        ["indexing"],
      ]);
      expect(mocks.sessionComplete).toHaveBeenCalledExactlyOnceWith(
        receiving.session_id,
        { signal },
      );
      expect(mocks.sessionWaitForTerminal).toHaveBeenCalledWith(
        finalizing,
        expect.objectContaining({
          signal,
          pollIntervalMs: 5,
          timeoutMs: 500,
          mutationNotification: "none",
        }),
      );
    },
  );

  it("resumes Comic EPUB from refreshed committed offsets without changing destination", async () => {
    const file = new File(["abcdef"], "book.epub");
    const stale = comicSession(file.name);
    const receiving = {
      ...stale,
      received_size_bytes: 2,
      files: [{ ...stale.files[0], received_size_bytes: 2 }],
    };
    mocks.sessionGet.mockResolvedValue(receiving);
    mockChunks();
    mocks.sessionComplete.mockResolvedValue({
      ...receiving,
      status: "finalizing",
    });
    mocks.sessionWaitForTerminal.mockResolvedValue({
      ...receiving,
      status: "linked",
      upload: { ...ready, content_kind: "comic" },
    });
    await uploadWebContentSourceAndWait(
      createWebContentUploadSource(file, "comic"),
      { session: stale },
    );
    expect(mocks.sessionGet).toHaveBeenCalledExactlyOnceWith(stale.session_id, {
      signal: undefined,
    });
    expect(
      mocks.sessionAppendChunk.mock.calls.map(([request]) => request.offset),
    ).toEqual([2, 5]);
    await expect(
      Promise.all(
        mocks.sessionAppendChunk.mock.calls.map(([request]) =>
          request.body.text(),
        ),
      ),
    ).resolves.toEqual(["cde", "f"]);
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each([
    ["book.epub", "reading", "comic", "file"],
    ["book.zip", "audiobook", "comic", "file"],
    ["book.zip", "comic", "audiobook", "zip"],
    ["book.zip", "comic", "comic", "zip"],
    ["book.zip", "audiobook", "audiobook", "file"],
  ] as const)(
    "rejects receiving %s (%s) against %s/%s with zero writes",
    async (name, destination, contentKind, inputKind) => {
      const receiving = comicSession(name, {
        content_kind: contentKind,
        input_kind: inputKind,
      });
      await expect(
        uploadWebContentSourceAndWait(
          createWebContentUploadSource(new File(["abcdef"], name), destination),
          { session: receiving },
        ),
      ).rejects.toMatchObject({ code: "content_upload.source_mismatch" });
      expectNoWrites();
    },
  );

  it.each(["name", "size", "server-kind", "server-input"])(
    "rejects a reselected %s mismatch before any chunk",
    async (mismatch) => {
      const receiving = comicSession("book.zip");
      mocks.sessionGet.mockResolvedValue({
        ...receiving,
        ...(mismatch === "server-kind" ? { content_kind: "audiobook" } : {}),
        ...(mismatch === "server-input" ? { input_kind: "zip" } : {}),
      });
      const file = new File(
        [mismatch === "size" ? "wrong" : "abcdef"],
        mismatch === "name" ? "other.zip" : "book.zip",
      );
      await expect(
        uploadWebContentSourceAndWait(
          createWebContentUploadSource(file, "comic"),
          { session: receiving },
        ),
      ).rejects.toMatchObject({ code: "content_upload.source_mismatch" });
      expectNoWrites();
    },
  );

  it.each(["comic", "audiobook"] as const)(
    "polls a restored finalizing %s placeholder without picker bytes",
    async (contentKind) => {
      const finalizing = uploadSession({
        content_kind: contentKind,
        name: "Restored source",
        status: "finalizing",
      });
      const placeholder = {
        name: finalizing.name,
        contentKind,
        inputKind: "file",
      } as WebContentUploadSource;
      Object.defineProperty(placeholder, "file", {
        get() {
          throw new Error("picker bytes unavailable");
        },
      });
      const completed = { ...ready, content_kind: contentKind };
      mocks.sessionWaitForTerminal.mockResolvedValue({
        ...finalizing,
        status: "linked",
        upload: completed,
      });
      await expect(
        uploadWebContentSourceAndWait(placeholder, { session: finalizing }),
      ).resolves.toBe(completed);
      expectNoWrites();
      expect(mocks.sessionGet).not.toHaveBeenCalled();
      expect(mocks.sessionWaitForTerminal).toHaveBeenCalledOnce();
    },
  );

  it("uses domain-neutral failure metadata without backend detail", async () => {
    await expect(
      uploadWebContentSourceAndWait(new File([], "book.cbz"), {
        session: comicSession("book.cbz", { status: "failed", error: null }),
      }),
    ).rejects.toMatchObject({
      code: "content_upload.session_failed",
      message: "The content could not be added.",
      retryable: false,
    });
    expectNoWrites();
  });

  it.each(["cancel", "account"] as const)(
    "stops comic chunks on %s and never completes a retired run",
    async (reason) => {
      let current = true;
      vi.mocked(authService.captureRuntimeGuard).mockReturnValue(() => current);
      const controller = new AbortController();
      const receiving = comicSession("book.cbz");
      mocks.sessionCreate.mockResolvedValue(receiving);
      mockChunks();
      const onProgress = vi.fn(() => {
        if (reason === "cancel") controller.abort();
        else current = false;
      });
      await expect(
        uploadWebContentSourceAndWait(
          createWebContentUploadSource(new File(["abcdef"], "book.cbz")),
          { signal: controller.signal, onProgress },
        ),
      ).rejects.toMatchObject({
        name: reason === "cancel" ? "AbortError" : "AuthRuntimeChangedError",
      });
      expect(mocks.sessionAppendChunk).toHaveBeenCalledTimes(1);
      expect(mocks.sessionComplete).not.toHaveBeenCalled();
      expect(mocks.sessionWaitForTerminal).not.toHaveBeenCalled();
    },
  );

  it("exposes status, history, and standalone polling without UI state", async () => {
    const signal = new AbortController().signal;
    await getContentUpload("upload-1", { signal });
    await listContentUploads({ limit: 12, cursor: "next", signal });
    await waitForTerminalContentUpload(accepted, { signal });

    expect(mocks.get).toHaveBeenCalledWith("upload-1", { signal });
    expect(mocks.list).toHaveBeenCalledWith({
      limit: 12,
      cursor: "next",
      signal,
    });
    expect(mocks.waitForTerminal).toHaveBeenCalledWith(accepted, { signal });
  });
});
