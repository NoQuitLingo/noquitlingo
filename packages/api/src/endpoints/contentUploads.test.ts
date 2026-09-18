import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  apiDelete: vi.fn(),
  apiGet: vi.fn(),
  apiPostForm: vi.fn(),
  captureRuntimeGuard: vi.fn<() => () => boolean>(),
  getSessionScope: vi.fn(),
  publishApiMutation: vi.fn(),
}));

vi.mock("../auth", () => ({
  apiDelete: mocks.apiDelete,
  apiGet: mocks.apiGet,
  apiPostForm: mocks.apiPostForm,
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
  CONTENT_UPLOAD_ACCEPT,
  CONTENT_UPLOAD_FILE_EXTENSIONS,
  CONTENT_UPLOAD_MEDIA_TYPES,
  contentUploadsApi,
  getContentUploadFormatFromFilename,
  isSupportedContentUploadFilename,
  isTerminalContentUploadStatus,
  notifyContentUploadBatchCompleted,
  subscribeContentUploadBatchCompletions,
  type ContentUpload,
} from "./contentUploads";

function upload(status: ContentUpload["status"]): ContentUpload {
  return {
    upload_id: "upload/one",
    asset_id: "asset one",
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

describe("contentUploadsApi", () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
    ]);
    expect(CONTENT_UPLOAD_MEDIA_TYPES).toEqual([
      "application/epub+zip",
      "application/pdf",
      "application/x-mobipocket-ebook",
      "application/vnd.amazon.ebook",
    ]);
    expect(CONTENT_UPLOAD_ACCEPT).toContain(".azw3");
    expect(getContentUploadFormatFromFilename("C:\\Books\\Study.AZW3")).toBe(
      "azw3",
    );
    expect(getContentUploadFormatFromFilename("archive.tar.gz")).toBeNull();
    expect(isSupportedContentUploadFilename("novel.mobi")).toBe(true);
    expect(isSupportedContentUploadFilename("notes.txt")).toBe(false);
    expect(isTerminalContentUploadStatus("indexing")).toBe(false);
    expect(isTerminalContentUploadStatus("ready")).toBe(true);
  });

  it("creates a multipart upload without announcing an accepted job as complete", async () => {
    const accepted = upload("queued");
    const formData = new FormData();
    formData.append("file", new Blob(["book"]), "book.epub");
    const signal = new AbortController().signal;
    mocks.apiPostForm.mockResolvedValue(accepted);

    await expect(contentUploadsApi.create(formData, { signal })).resolves.toBe(
      accepted,
    );

    expect(mocks.apiPostForm).toHaveBeenCalledWith(
      "/api/content/uploads",
      formData,
      {
        cache: "no-store",
        headers: { Accept: "application/json" },
        mutationNotification: "none",
        signal,
      },
    );
    expect(mocks.publishApiMutation).not.toHaveBeenCalled();
  });

  it("encodes identifiers and bounds cursor history requests", async () => {
    const signal = new AbortController().signal;
    mocks.apiGet
      .mockResolvedValueOnce(upload("validating"))
      .mockResolvedValueOnce({
        items: [],
        next_cursor: null,
      });
    mocks.apiDelete.mockResolvedValue({
      asset_id: "asset one",
      status: "removed",
      retained_claims: 1,
      learning_data_retained: true,
    });

    await contentUploadsApi.get("upload/one", { signal });
    await contentUploadsApi.list({
      cursor: "next/cursor+",
      limit: 5_000,
      signal,
    });
    await contentUploadsApi.remove("asset one", { signal });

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
    expect(mocks.apiDelete).toHaveBeenCalledWith(
      "/api/content/uploads/assets/asset%20one",
      { signal },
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
