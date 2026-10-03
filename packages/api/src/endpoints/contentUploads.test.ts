import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  apiGet: vi.fn(),
  apiPost: vi.fn(),
  authFetch: vi.fn(),
  apiErrorFromResponse: vi.fn(),
  captureRuntimeGuard: vi.fn<() => () => boolean>(),
  getSessionScope: vi.fn(),
  publishApiMutation: vi.fn(),
}));

vi.mock("../auth", () => ({
  ApiError: class ApiError extends Error {
    readonly status: number;
    readonly retryable: boolean;
    constructor(
      status: number,
      message: string,
      _response?: Response,
      metadata?: { retryable?: boolean },
    ) {
      super(message);
      this.status = status;
      this.retryable = metadata?.retryable ?? false;
    }
  },
  apiErrorFromResponse: mocks.apiErrorFromResponse,
  apiGet: mocks.apiGet,
  apiPost: mocks.apiPost,
  authFetch: mocks.authFetch,
  authService: {
    captureRuntimeGuard: mocks.captureRuntimeGuard,
    getSessionScope: mocks.getSessionScope,
  },
  AuthRuntimeChangedError: class AuthRuntimeChangedError extends Error {
    constructor() {
      super("Authentication runtime changed");
      this.name = "AuthRuntimeChangedError";
    }
  },
}));

vi.mock("../apiMutations", () => ({
  publishApiMutation: mocks.publishApiMutation,
}));

import {
  COMIC_CONTENT_UPLOAD_FORMATS,
  CONTENT_UPLOAD_ACCEPT,
  CONTENT_UPLOAD_FILE_EXTENSIONS,
  CONTENT_UPLOAD_MEDIA_TYPES,
  classifyContentUploadFilename,
  contentUploadsApi,
  getContentUploadDestinations,
  getContentUploadFormatFromFilename,
  isSupportedContentUploadFilename,
  isTerminalContentUploadStatus,
  notifyContentUploadBatchCompleted,
  subscribeContentUploadBatchCompletions,
  type ContentUpload,
  type ContentUploadKind,
  type ContentUploadSession,
} from "./contentUploads";

function upload(status: ContentUpload["status"]): ContentUpload {
  return {
    upload_id: "upload/one",
    asset_id: "asset one",
    content_kind: "reading",
    status,
    reused: false,
    format: "epub",
    size_bytes: 42,
    title: status === "ready" ? "Ready book" : null,
    item_id: status === "ready" ? "book:ready" : null,
    source_item_id: status === "ready" ? 7 : null,
    original_filename: "book.epub",
    error:
      status === "failed"
        ? { code: "content_upload.invalid_epub", retryable: false }
        : null,
    created_at: "2026-09-17T00:00:00Z",
    updated_at: "2026-09-17T00:00:01Z",
  };
}

function uploadSession(
  status: ContentUploadSession["status"] = "receiving",
  overrides: Partial<ContentUploadSession> = {},
): ContentUploadSession {
  return {
    session_id: "session/one",
    content_kind: "audiobook",
    input_kind: "file",
    name: "book.mp3",
    status,
    total_size_bytes: 12,
    received_size_bytes: status === "receiving" ? 3 : 12,
    file_count: 1,
    files: [
      {
        file_id: "file/one",
        ordinal: 0,
        relative_path: "book.mp3",
        size_bytes: 12,
        received_size_bytes: status === "receiving" ? 3 : 12,
      },
    ],
    max_chunk_bytes: 4,
    expires_at: "2026-09-18T12:00:00Z",
    upload: null,
    error: null,
    created_at: "2026-09-18T00:00:00Z",
    updated_at: "2026-09-18T00:00:01Z",
    ...overrides,
  };
}

describe("contentUploadsApi", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mocks.captureRuntimeGuard.mockReturnValue(() => true);
    mocks.getSessionScope.mockReturnValue("account-a");
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("publishes one cross-platform allowlist for all backend-supported formats", () => {
    expect(CONTENT_UPLOAD_FILE_EXTENSIONS).toEqual([
      ".epub",
      ".pdf",
      ".mobi",
      ".azw",
      ".azw3",
      ".mp3",
      ".m4a",
      ".m4b",
      ".wav",
      ".zip",
      ".cbz",
      ".cbr",
      ".rar",
    ]);
    expect(CONTENT_UPLOAD_MEDIA_TYPES).toEqual([
      "application/epub+zip",
      "application/pdf",
      "application/x-mobipocket-ebook",
      "application/vnd.amazon.ebook",
      "audio/mpeg",
      "audio/mp4",
      "audio/wav",
      "application/zip",
      "application/vnd.comicbook+zip",
      "application/vnd.comicbook-rar",
      "application/vnd.rar",
    ]);
    expect(COMIC_CONTENT_UPLOAD_FORMATS).toEqual([
      "cbz",
      "cbr",
      "zip",
      "rar",
      "epub",
    ]);
    for (const format of COMIC_CONTENT_UPLOAD_FORMATS) {
      expect(CONTENT_UPLOAD_ACCEPT.split(",")).toContain(`.${format}`);
    }
    expect(CONTENT_UPLOAD_ACCEPT).not.toContain(".7z");
    expect(CONTENT_UPLOAD_ACCEPT).toContain(".azw3");
    expect(getContentUploadFormatFromFilename("C:\\Books\\Study.AZW3")).toBe(
      "azw3",
    );
    expect(getContentUploadFormatFromFilename("archive.tar.gz")).toBeNull();
    expect(isSupportedContentUploadFilename("novel.mobi")).toBe(true);
    expect(isSupportedContentUploadFilename("chapter.M4B")).toBe(true);
    expect(isSupportedContentUploadFilename("book.zip")).toBe(true);
    expect(isSupportedContentUploadFilename("notes.txt")).toBe(false);
    expect(classifyContentUploadFilename("book.zip")).toEqual({
      contentKind: "audiobook",
      inputKind: "zip",
      format: "zip",
    });
    expect(classifyContentUploadFilename("book.epub")).toEqual({
      contentKind: "reading",
      inputKind: "file",
      format: "epub",
    });
    expect(isTerminalContentUploadStatus("indexing")).toBe(false);
    expect(isTerminalContentUploadStatus("ready")).toBe(true);
  });

  it.each([
    ["epub", ["reading", "comic"]],
    ["zip", ["audiobook", "comic"]],
    ["cbz", ["comic"]],
    ["cbr", ["comic"]],
    ["rar", ["comic"]],
    ["pdf", ["reading"]],
    ["mobi", ["reading"]],
    ["azw", ["reading"]],
    ["azw3", ["reading"]],
    ["mp3", ["audiobook"]],
    ["m4a", ["audiobook"]],
    ["m4b", ["audiobook"]],
    ["wav", ["audiobook"]],
    ["7z", []],
    ["txt", []],
  ] as const)(
    "classifies every explicit destination and default for %s",
    (format, valid) => {
      const filename = `C:\\Books\\BOOK.${format.toUpperCase()}`;
      expect(getContentUploadDestinations(filename)).toEqual(valid);
      for (const destination of ["reading", "audiobook", "comic"] as const) {
        const classification = classifyContentUploadFilename(
          filename,
          destination,
        );
        if ((valid as readonly ContentUploadKind[]).includes(destination)) {
          expect(classification).toEqual({
            contentKind: destination,
            inputKind:
              destination === "audiobook" && format === "zip" ? "zip" : "file",
            format,
          });
        } else {
          expect(classification).toBeNull();
        }
      }
      expect(classifyContentUploadFilename(filename)?.contentKind ?? null).toBe(
        valid[0] ?? null,
      );
    },
  );

  it.each([false, true])(
    "keeps multipart admission in shared auth with injected transport=%s",
    async (injectTransport) => {
      const accepted = upload("queued");
      const formData = new FormData();
      formData.append("file", new Blob(["book"]), "book.epub");
      const signal = new AbortController().signal;
      const fetchImplementation = injectTransport ? vi.fn() : undefined;
      mocks.authFetch.mockResolvedValue(Response.json(accepted));

      await expect(
        contentUploadsApi.create(formData, { signal, fetchImplementation }),
      ).resolves.toEqual(accepted);

      expect(mocks.authFetch).toHaveBeenCalledExactlyOnceWith(
        "/api/content/uploads",
        {
          method: "POST",
          body: formData,
          cache: "no-store",
          headers: { Accept: "application/json" },
          mutationNotification: "none",
          signal,
        },
        ...(fetchImplementation ? [fetchImplementation] : []),
      );
      expect(mocks.publishApiMutation).not.toHaveBeenCalled();
    },
  );

  it("rejects multipart completion after account retirement", async () => {
    let current = true;
    mocks.captureRuntimeGuard.mockImplementation(() => () => current);
    mocks.authFetch.mockImplementation(async () => {
      current = false;
      return Response.json(upload("queued"));
    });
    await expect(
      contentUploadsApi.create(new FormData()),
    ).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    expect(mocks.publishApiMutation).not.toHaveBeenCalled();
  });

  it.each(["audiobook", "comic"] as const)(
    "creates, resumes, completes, and cancels %s sessions",
    async (contentKind) => {
      const receiving = uploadSession("receiving", {
        content_kind: contentKind,
      });
      const finalizing = uploadSession("finalizing", {
        content_kind: contentKind,
        received_size_bytes: 12,
        files: [
          {
            file_id: "file/one",
            ordinal: 0,
            relative_path: "book.mp3",
            size_bytes: 12,
            received_size_bytes: 12,
          },
        ],
      });
      const canceled = uploadSession("canceled", { content_kind: contentKind });
      mocks.apiPost
        .mockResolvedValueOnce(receiving)
        .mockResolvedValueOnce(finalizing);
      mocks.apiGet
        .mockResolvedValueOnce({ items: [receiving] })
        .mockResolvedValueOnce(receiving);
      mocks.authFetch
        .mockResolvedValueOnce(
          new Response(
            JSON.stringify({
              file_id: "file/one",
              received_size_bytes: 7,
              session_received_size_bytes: 7,
              session_total_size_bytes: 12,
            }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify(canceled), {
            status: 200,
            headers: { "Content-Type": "application/json" },
          }),
        );
      const signal = new AbortController().signal;
      const createRequest = {
        content_kind: contentKind,
        input_kind: "file" as const,
        name: "book.mp3",
        files: [{ relative_path: "book.mp3", size_bytes: 12 }],
      };

      await expect(
        contentUploadsApi.sessions.create(createRequest, { signal }),
      ).resolves.toEqual(receiving);
      await expect(
        contentUploadsApi.sessions.list({ limit: 500, signal }),
      ).resolves.toEqual({ items: [receiving] });
      await expect(
        contentUploadsApi.sessions.get("session/one", { signal }),
      ).resolves.toEqual(receiving);
      const body = new Blob(["next"]);
      const fetchImplementation = vi.fn();
      await expect(
        contentUploadsApi.sessions.appendChunk({
          sessionId: "session/one",
          fileId: "file/one",
          offset: 3,
          body,
          fetchImplementation,
          signal,
        }),
      ).resolves.toMatchObject({ received_size_bytes: 7 });
      await expect(
        contentUploadsApi.sessions.complete("session/one", { signal }),
      ).resolves.toEqual(finalizing);
      await expect(
        contentUploadsApi.sessions.cancel("session/one", { signal }),
      ).resolves.toEqual(canceled);

      expect(mocks.apiPost).toHaveBeenNthCalledWith(
        1,
        "/api/content/uploads/sessions",
        createRequest,
        expect.objectContaining({ mutationNotification: "none", signal }),
      );
      expect(mocks.apiGet).toHaveBeenNthCalledWith(
        1,
        "/api/content/uploads/sessions?active=true&limit=100",
        { cache: "no-store", signal },
      );
      expect(mocks.authFetch).toHaveBeenNthCalledWith(
        1,
        "/api/content/uploads/sessions/session%2Fone/files/file%2Fone",
        expect.objectContaining({
          method: "PATCH",
          body,
          mutationNotification: "none",
          signal,
        }),
        fetchImplementation,
      );
      expect(mocks.authFetch).toHaveBeenNthCalledWith(
        2,
        "/api/content/uploads/sessions/session%2Fone",
        expect.objectContaining({
          method: "DELETE",
          mutationNotification: "none",
        }),
      );
    },
  );

  it("encodes identifiers and bounds cursor history requests", async () => {
    const signal = new AbortController().signal;
    mocks.apiGet
      .mockResolvedValueOnce(upload("validating"))
      .mockResolvedValueOnce({
        items: [],
        next_cursor: null,
      });
    await contentUploadsApi.get("upload/one", { signal });
    await contentUploadsApi.list({
      cursor: "next/cursor+",
      limit: 5_000,
      signal,
    });
    expect(contentUploadsApi).not.toHaveProperty("remove");

    expect(mocks.apiGet).toHaveBeenNthCalledWith(
      1,
      "/api/content/uploads/upload%2Fone",
      { cache: "no-store", signal },
    );
    expect(mocks.apiGet).toHaveBeenNthCalledWith(
      2,
      "/api/content/uploads?limit=100&cursor=next%2Fcursor%2B",
      { cache: "no-store", signal },
    );
  });

  it("polls serially to ready and then invalidates the initiating account library", async () => {
    vi.useFakeTimers();
    const updates: ContentUpload["status"][] = [];
    mocks.apiGet
      .mockResolvedValueOnce(upload("validating"))
      .mockResolvedValueOnce(upload("indexing"))
      .mockResolvedValueOnce(upload("ready"));

    const pending = contentUploadsApi.waitForTerminal("upload/one", {
      pollIntervalMs: 25,
      timeoutMs: 1_000,
      onUpdate: (value) => updates.push(value.status),
    });
    await vi.advanceTimersByTimeAsync(50);

    await expect(pending).resolves.toMatchObject({ status: "ready" });
    expect(updates).toEqual(["validating", "indexing", "ready"]);
    expect(mocks.apiGet).toHaveBeenCalledTimes(3);
    expect(mocks.publishApiMutation).toHaveBeenCalledExactlyOnceWith(
      "account-a",
      "POST",
      "/api/content/uploads",
    );
  });

  it.each(["audiobook", "comic"] as const)(
    "polls a linked %s session and publishes a narrow completion",
    async (contentKind) => {
      vi.useFakeTimers();
      const finalizing = uploadSession("finalizing", {
        content_kind: contentKind,
        received_size_bytes: 12,
      });
      const indexing = uploadSession("linked", {
        received_size_bytes: 12,
        content_kind: contentKind,
        upload: { ...upload("indexing"), content_kind: contentKind },
      });
      const ready = uploadSession("linked", {
        received_size_bytes: 12,
        content_kind: contentKind,
        upload: { ...upload("ready"), content_kind: contentKind },
      });
      mocks.apiGet.mockResolvedValueOnce(indexing).mockResolvedValueOnce(ready);
      const updates: ContentUploadSession["status"][] = [];

      const pending = contentUploadsApi.sessions.waitForTerminal(finalizing, {
        pollIntervalMs: 25,
        timeoutMs: 1_000,
        onUpdate: (session) => updates.push(session.status),
      });
      await vi.advanceTimersByTimeAsync(50);

      await expect(pending).resolves.toEqual(ready);
      expect(updates).toEqual(["finalizing", "linked", "linked"]);
      expect(mocks.publishApiMutation).toHaveBeenCalledExactlyOnceWith(
        "account-a",
        "POST",
        "/api/content/uploads/sessions/session%2Fone/complete",
      );
    },
  );

  it("defers per-file invalidation without publishing a broad batch mutation", async () => {
    const ready = upload("ready");

    await expect(
      contentUploadsApi.waitForTerminal(ready, {
        mutationNotification: "none",
      }),
    ).resolves.toBe(ready);

    expect(mocks.publishApiMutation).not.toHaveBeenCalled();

    const completed = vi.fn();
    const unsubscribe = subscribeContentUploadBatchCompletions(completed);
    try {
      notifyContentUploadBatchCompleted();

      expect(completed).toHaveBeenCalledExactlyOnceWith({
        scope: "account-a",
      });
      expect(mocks.publishApiMutation).not.toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  it("returns terminal failures without another read or library invalidation", async () => {
    const failed = upload("failed");
    const onUpdate = vi.fn();

    await expect(
      contentUploadsApi.waitForTerminal(failed, { onUpdate }),
    ).resolves.toBe(failed);

    expect(onUpdate).toHaveBeenCalledExactlyOnceWith(failed);
    expect(mocks.apiGet).not.toHaveBeenCalled();
    expect(mocks.publishApiMutation).not.toHaveBeenCalled();
  });

  it("publishes removal discovered while polling as a library invalidation", async () => {
    const removed = upload("removed");

    await contentUploadsApi.waitForTerminal(removed);

    expect(mocks.publishApiMutation).toHaveBeenCalledExactlyOnceWith(
      "account-a",
      "DELETE",
      "/api/content/uploads/assets/asset%20one",
    );
  });

  it("cancels a pending poll without a late status read", async () => {
    vi.useFakeTimers();
    const controller = new AbortController();
    const pending = contentUploadsApi.waitForTerminal(upload("validating"), {
      pollIntervalMs: 500,
      timeoutMs: 5_000,
      signal: controller.signal,
    });
    const rejection = expect(pending).rejects.toMatchObject({
      name: "AbortError",
    });

    controller.abort();
    await rejection;
    await vi.runAllTimersAsync();
    expect(mocks.apiGet).not.toHaveBeenCalled();
    expect(mocks.publishApiMutation).not.toHaveBeenCalled();
  });

  it("rejects a late result when the authentication runtime changes", async () => {
    let current = true;
    mocks.captureRuntimeGuard.mockReturnValue(() => current);
    mocks.apiGet.mockImplementation(async () => {
      current = false;
      return upload("ready");
    });

    await expect(
      contentUploadsApi.waitForTerminal("upload/one", { timeoutMs: 1_000 }),
    ).rejects.toMatchObject({ name: "AuthRuntimeChangedError" });
    expect(mocks.publishApiMutation).not.toHaveBeenCalled();
  });

  it.each(["abort", "timeout", "account"] as const)(
    "retires comic session polling on %s without late publication",
    async (reason) => {
      vi.useFakeTimers();
      let current = true;
      mocks.captureRuntimeGuard.mockReturnValue(() => current);
      const controller = new AbortController();
      const onUpdate = vi.fn();
      const pending = contentUploadsApi.sessions.waitForTerminal(
        uploadSession("finalizing", { content_kind: "comic" }),
        {
          signal: controller.signal,
          pollIntervalMs: 25,
          timeoutMs: 100,
          onUpdate,
        },
      );
      const rejection = expect(pending).rejects.toMatchObject({
        name:
          reason === "abort"
            ? "AbortError"
            : reason === "timeout"
              ? "RequestTimeoutError"
              : "AuthRuntimeChangedError",
      });
      if (reason === "abort") controller.abort();
      if (reason === "account") current = false;
      if (reason === "timeout")
        mocks.apiGet.mockReturnValue(new Promise(() => undefined));
      await vi.advanceTimersByTimeAsync(100);
      await rejection;
      expect(onUpdate).toHaveBeenCalledTimes(1);
      expect(mocks.publishApiMutation).not.toHaveBeenCalled();
      expect(mocks.apiGet).toHaveBeenCalledTimes(reason === "timeout" ? 1 : 0);
    },
  );

  it("bounds the whole poll operation when a status request stalls", async () => {
    vi.useFakeTimers();
    mocks.apiGet.mockReturnValue(new Promise(() => undefined));
    const pending = contentUploadsApi.waitForTerminal("upload/one", {
      timeoutMs: 100,
    });
    const rejection = expect(pending).rejects.toMatchObject({
      name: "RequestTimeoutError",
      code: "network.timeout",
    });

    await vi.advanceTimersByTimeAsync(100);
    await rejection;
    expect(mocks.publishApiMutation).not.toHaveBeenCalled();
  });
});
