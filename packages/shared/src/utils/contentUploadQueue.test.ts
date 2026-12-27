import { describe, expect, it, vi } from "vitest";
import type {
  ContentUpload,
  ContentUploadSession,
  ContentUploadWaitOptions,
} from "@noquitlingo/api";

import {
  ContentUploadQueue,
  type ContentUploadQueueExecutionOptions,
  type ContentUploadQueueSource,
} from "./contentUploadQueue";

type Source = ContentUploadQueueSource;

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason?: unknown) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((accept, decline) => {
    resolve = accept;
    reject = decline;
  });
  return { promise, resolve, reject };
}

function upload(
  status: ContentUpload["status"],
  overrides: Partial<ContentUpload> = {},
): ContentUpload {
  return {
    upload_id: "upload-1",
    asset_id: "asset-1",
    content_kind: "reading",
    status,
    reused: false,
    format: "epub",
    size_bytes: 128,
    title: null,
    item_id: null,
    source_item_id: null,
    original_filename: "book.epub",
    error: null,
    created_at: "2026-09-17T00:00:00Z",
    updated_at: "2026-09-17T00:00:00Z",
    ...overrides,
  };
}

function session(
  status: ContentUploadSession["status"] = "receiving",
  overrides: Partial<ContentUploadSession> = {},
): ContentUploadSession {
  return {
    session_id: "session-1",
    content_kind: "audiobook",
    input_kind: "file",
    name: "book.mp3",
    status,
    total_size_bytes: 100,
    received_size_bytes: status === "receiving" ? 40 : 100,
    file_count: 1,
    files: [
      {
        file_id: "file-1",
        ordinal: 0,
        relative_path: "book.mp3",
        size_bytes: 100,
        received_size_bytes: status === "receiving" ? 40 : 100,
      },
    ],
    max_chunk_bytes: 20,
    expires_at: "2026-09-18T12:00:00Z",
    upload: null,
    error: null,
    created_at: "2026-09-18T00:00:00Z",
    updated_at: "2026-09-18T00:00:01Z",
    ...overrides,
  };
}

describe("ContentUploadQueue", () => {
  it("processes files sequentially and publishes backend phases", async () => {
    const first = deferred<ContentUpload>();
    const second = deferred<ContentUpload>();
    const optionsByName = new Map<string, ContentUploadWaitOptions>();
    const executor = vi.fn(
      (source: Source, options: ContentUploadWaitOptions) => {
        optionsByName.set(source.name, options);
        return source.name === "first.epub" ? first.promise : second.promise;
      },
    );
    const onBatchSettled = vi.fn();
    const queue = new ContentUploadQueue(executor, { onBatchSettled });

    queue.enqueue([{ name: "first.epub" }, { name: "second.pdf" }]);

    expect(executor).toHaveBeenCalledTimes(1);
    expect(queue.getSnapshot()).toMatchObject({
      totalCount: 2,
      activeCount: 2,
      finishedCount: 0,
      isActive: true,
    });
    expect(queue.getSnapshot().items.map((item) => item.phase)).toEqual([
      "uploading",
      "waiting",
    ]);

    optionsByName
      .get("first.epub")
      ?.onUpdate?.(upload("validating", { upload_id: "first" }));
    expect(queue.getSnapshot().items[0]).toMatchObject({
      phase: "validating",
      upload: { upload_id: "first" },
    });
    optionsByName
      .get("first.epub")
      ?.onUpdate?.(upload("ready", { upload_id: "first" }));
    expect(queue.getSnapshot().items[0]?.phase).toBe("validating");

    first.resolve(upload("ready", { upload_id: "first" }));
    await vi.waitFor(() => expect(executor).toHaveBeenCalledTimes(2));
    expect(queue.getSnapshot().items.map((item) => item.phase)).toEqual([
      "ready",
      "uploading",
    ]);
    expect(onBatchSettled).not.toHaveBeenCalled();
    expect(optionsByName.get("first.epub")?.mutationNotification).toBe("none");
    expect(optionsByName.get("second.pdf")?.mutationNotification).toBe("none");

    second.resolve(upload("ready", { upload_id: "second" }));
    await vi.waitFor(() =>
      expect(queue.getSnapshot()).toMatchObject({
        activeCount: 0,
        finishedCount: 2,
        readyCount: 2,
        failedCount: 0,
        isActive: false,
      }),
    );
    expect(onBatchSettled).toHaveBeenCalledExactlyOnceWith({
      failedCount: 0,
      readyCount: 2,
    });
  });

  it("retries a retryable terminal failure with the retained source", async () => {
    const executor = vi
      .fn<(source: Source) => Promise<ContentUpload>>()
      .mockResolvedValueOnce(
        upload("failed", {
          error: { code: "content_upload.index_failed", retryable: true },
        }),
      )
      .mockResolvedValueOnce(upload("ready"));
    const queue = new ContentUploadQueue(executor);
    const [id] = queue.enqueue([{ name: "retry.epub" }]);

    await vi.waitFor(() =>
      expect(queue.getSnapshot().items[0]).toMatchObject({
        phase: "failed",
        retryable: true,
      }),
    );
    expect(queue.retry(id)).toBe(true);

    await vi.waitFor(() =>
      expect(queue.getSnapshot().items[0]).toMatchObject({
        phase: "ready",
        attempt: 2,
      }),
    );
    expect(executor).toHaveBeenCalledTimes(2);
  });

  it("does not retry a non-retryable request failure", async () => {
    const failure = Object.assign(new Error("unsafe server detail"), {
      status: 415,
      retryable: false,
    });
    const queue = new ContentUploadQueue<Source>(async () => {
      throw failure;
    });
    const [id] = queue.enqueue([{ name: "wrong.epub" }]);

    await vi.waitFor(() =>
      expect(queue.getSnapshot().items[0]).toMatchObject({
        phase: "failed",
        retryable: false,
        failure,
      }),
    );
    expect(queue.retry(id)).toBe(false);
  });

  it.each(["audiobook", "comic"] as const)(
    "reports byte progress and pauses %s between attempts",
    async (contentKind) => {
      const second = deferred<ContentUpload>();
      const options: ContentUploadQueueExecutionOptions[] = [];
      const executor = vi.fn(
        (_source: Source, runOptions: ContentUploadQueueExecutionOptions) => {
          options.push(runOptions);
          if (options.length === 2) return second.promise;
          return new Promise<ContentUpload>((_resolve, reject) => {
            runOptions.signal?.addEventListener(
              "abort",
              () => {
                const error = new Error("Request aborted");
                error.name = "AbortError";
                reject(error);
              },
              { once: true },
            );
          });
        },
      );
      const queue = new ContentUploadQueue(executor);
      const [id] = queue.enqueue([
        {
          name: "book.mp3",
          contentKind,
          inputKind: "file" as const,
          totalSizeBytes: 100,
        },
      ]);

      options[0]?.onSession?.(
        session("receiving", { content_kind: contentKind }),
      );
      options[0]?.onProgress?.(40, 100);
      expect(queue.getSnapshot().items[0]).toMatchObject({
        phase: "uploading",
        committedSizeBytes: 40,
        totalSizeBytes: 100,
        session: { session_id: "session-1" },
      });
      expect(queue.pause(id)).toBe(true);
      expect(queue.getSnapshot().items[0]?.phase).toBe("paused");
      options[0]?.onProgress?.(80, 100);
      expect(queue.getSnapshot().items[0]?.committedSizeBytes).toBe(40);
      expect(queue.resume(id)).toBe(true);

      await vi.waitFor(() => expect(executor).toHaveBeenCalledTimes(2));
      expect(options[1]?.session?.session_id).toBe("session-1");
      second.resolve(upload("ready", { content_kind: contentKind }));
      await vi.waitFor(() =>
        expect(queue.getSnapshot().items[0]?.phase).toBe("ready"),
      );
    },
  );

  it("reattaches post-transfer sessions and asks for receiving sources again", async () => {
    const completed = deferred<ContentUpload>();
    const executor = vi.fn(() => completed.promise);
    const queue = new ContentUploadQueue(executor);

    const [receivingId, finalizingId] = queue.reattach([
      session("receiving"),
      { ...session("finalizing"), session_id: "session-2" },
    ]);

    expect(queue.getSnapshot().items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: receivingId, phase: "reselect" }),
        expect.objectContaining({ id: finalizingId, phase: "checking" }),
      ]),
    );
    expect(executor).toHaveBeenCalledTimes(1);
    completed.resolve(upload("ready", { content_kind: "audiobook" }));
    await vi.waitFor(() =>
      expect(
        queue.getSnapshot().items.find((item) => item.id === finalizingId)
          ?.phase,
      ).toBe("ready"),
    );
  });

  it("rejects reselect destination/input changes before invoking an executor", async () => {
    const executor = vi
      .fn<(source: Source) => Promise<ContentUpload>>()
      .mockResolvedValue(upload("ready", { content_kind: "comic" }));
    const queue = new ContentUploadQueue(executor);
    const receiving = session("receiving", {
      content_kind: "comic",
      name: "book.zip",
    });
    const [id] = queue.reattach([receiving]);
    for (const source of [
      { name: "book.zip", contentKind: "audiobook", inputKind: "zip" },
      { name: "book.zip", contentKind: "audiobook", inputKind: "file" },
      { name: "book.zip", contentKind: "reading", inputKind: "file" },
      { name: "book.zip", contentKind: "comic", inputKind: "zip" },
      { name: "book.zip" },
    ] as const) {
      expect(queue.reselect(id, source)).toBe(false);
      expect(queue.getSnapshot().items[0]).toMatchObject({
        phase: "reselect",
        contentKind: "comic",
        inputKind: "file",
        session: receiving,
      });
      expect(executor).not.toHaveBeenCalled();
    }
    const source: Source = {
      name: "book.zip",
      contentKind: "comic",
      inputKind: "file",
    };
    expect(queue.reselect(id, source)).toBe(true);
    expect(executor).toHaveBeenCalledExactlyOnceWith(
      source,
      expect.objectContaining({ session: receiving }),
    );
    await vi.waitFor(() =>
      expect(queue.getSnapshot().items[0]?.phase).toBe("ready"),
    );
    expect(queue.getSnapshot().items[0]?.contentKind).toBe("comic");
  });

  it("cancels an incomplete comic session through its owner", async () => {
    const receiving = session("receiving", { content_kind: "comic" });
    const cancelSession = vi
      .fn()
      .mockResolvedValue({ ...receiving, status: "canceled" });
    const executor = vi.fn<() => Promise<ContentUpload>>();
    const onBatchSettled = vi.fn();
    const queue = new ContentUploadQueue(executor, {
      cancelSession,
      onBatchSettled,
    });
    const [id] = queue.reattach([receiving]);
    await expect(queue.cancel(id)).resolves.toBe(true);
    expect(cancelSession).toHaveBeenCalledExactlyOnceWith(receiving, {});
    expect(queue.getSnapshot().items[0]?.phase).toBe("canceled");
    expect(queue.getSnapshot()).toMatchObject({
      activeCount: 0,
      finishedCount: 1,
      readyCount: 0,
      failedCount: 0,
      isActive: false,
    });
    expect(onBatchSettled).toHaveBeenCalledExactlyOnceWith({
      readyCount: 0,
      failedCount: 0,
    });
    expect(queue.retry(id)).toBe(false);
    queue.clearSettled();
    expect(queue.getSnapshot().totalCount).toBe(0);
    expect(executor).not.toHaveBeenCalled();
  });

  it.each([false, true])(
    "waits for active cancellation before the next intake (cancel fails: %s)",
    async (fails) => {
      const pendingCancel = deferred<ContentUploadSession>();
      const onBatchSettled = vi.fn();
      const executor = vi.fn(
        (_source: Source, options: ContentUploadQueueExecutionOptions) => {
          if (_source.name === "next.epub")
            return Promise.resolve(upload("ready"));
          options.onSession?.(session());
          return new Promise<ContentUpload>((_resolve, reject) => {
            options.signal?.addEventListener("abort", () =>
              reject(
                Object.assign(new Error("aborted"), { name: "AbortError" }),
              ),
            );
          });
        },
      );
      const queue = new ContentUploadQueue(executor, {
        cancelSession: () => pendingCancel.promise,
        onBatchSettled,
      });
      const [id] = queue.enqueue([
        { name: "book.mp3", contentKind: "audiobook" },
        { name: "next.epub" },
      ]);
      const cancellation = queue.cancel(id);
      await Promise.resolve();
      await Promise.resolve();
      expect(executor).toHaveBeenCalledTimes(1);
      expect(onBatchSettled).not.toHaveBeenCalled();
      if (fails) pendingCancel.reject(new Error("cancel unavailable"));
      else pendingCancel.resolve(session("canceled"));
      await expect(cancellation).resolves.toBe(true);
      await vi.waitFor(() =>
        expect(onBatchSettled).toHaveBeenCalledExactlyOnceWith({
          readyCount: 1,
          failedCount: fails ? 1 : 0,
        }),
      );
      expect(queue.getSnapshot()).toMatchObject({
        activeCount: 0,
        finishedCount: 2,
        readyCount: 1,
        failedCount: fails ? 1 : 0,
      });
      expect(queue.getSnapshot().items[0]?.phase).toBe(
        fails ? "failed" : "canceled",
      );
    },
  );

  it.each([false, true])(
    "retires a pending cancel reply on account reset (cancel fails: %s)",
    async (fails) => {
      const pendingCancel = deferred<ContentUploadSession>();
      const onBatchSettled = vi.fn();
      const queue = new ContentUploadQueue(async () => upload("ready"), {
        cancelSession: () => pendingCancel.promise,
        onBatchSettled,
      });
      const [id] = queue.reattach([session()]);
      const cancellation = queue.cancel(id);
      queue.reset();
      queue.enqueue([{ name: "new-account.epub" }]);
      await vi.waitFor(() =>
        expect(onBatchSettled).toHaveBeenCalledExactlyOnceWith({
          readyCount: 1,
          failedCount: 0,
        }),
      );
      if (fails) pendingCancel.reject(new Error("retired cancel"));
      else pendingCancel.resolve(session("canceled"));
      await expect(cancellation).resolves.toBe(false);
      expect(onBatchSettled).toHaveBeenCalledTimes(1);
      expect(queue.getSnapshot().items).toEqual([
        expect.objectContaining({ name: "new-account.epub", phase: "ready" }),
      ]);
      expect(queue.getSnapshot().failedCount).toBe(0);
    },
  );

  it("ignores retired comic session callbacks and completion after account reset", async () => {
    const oldRun = deferred<ContentUpload>();
    const nextRun = deferred<ContentUpload>();
    const options: ContentUploadQueueExecutionOptions[] = [];
    const onBatchSettled = vi.fn();
    const executor = vi.fn(
      (_source: Source, current: ContentUploadQueueExecutionOptions) => {
        options.push(current);
        return options.length === 1 ? oldRun.promise : nextRun.promise;
      },
    );
    const queue = new ContentUploadQueue(executor, { onBatchSettled });
    queue.enqueue([
      { name: "old.cbz", contentKind: "comic", inputKind: "file" },
    ]);
    queue.reset();
    queue.enqueue([
      { name: "new.cbz", contentKind: "comic", inputKind: "file" },
    ]);
    expect(options[0].signal?.aborted).toBe(true);
    options[0].onSession?.(session("finalizing", { content_kind: "comic" }));
    options[0].onProgress?.(100, 100);
    options[0].onUpdate?.(upload("ready"));
    oldRun.resolve(upload("ready", { content_kind: "comic" }));
    await oldRun.promise;
    expect(queue.getSnapshot().items).toEqual([
      expect.objectContaining({
        name: "new.cbz",
        phase: "uploading",
        committedSizeBytes: 0,
      }),
    ]);
    expect(onBatchSettled).not.toHaveBeenCalled();
    nextRun.resolve(upload("ready", { content_kind: "comic" }));
    await vi.waitFor(() =>
      expect(onBatchSettled).toHaveBeenCalledExactlyOnceWith({
        readyCount: 1,
        failedCount: 0,
      }),
    );
  });

  it("aborts and retires account-scoped work on reset", async () => {
    let receivedSignal: AbortSignal | undefined;
    const executor = vi.fn(
      (_source: Source, options: ContentUploadWaitOptions) => {
        receivedSignal = options.signal;
        return new Promise<ContentUpload>((_resolve, reject) => {
          options.signal?.addEventListener(
            "abort",
            () => {
              const error = new Error("Request aborted");
              error.name = "AbortError";
              reject(error);
            },
            { once: true },
          );
        });
      },
    );
    const queue = new ContentUploadQueue(executor);
    queue.enqueue([{ name: "private.epub" }]);

    queue.reset();

    expect(receivedSignal?.aborted).toBe(true);
    expect(queue.getSnapshot()).toEqual({
      items: [],
      totalCount: 0,
      activeCount: 0,
      finishedCount: 0,
      readyCount: 0,
      failedCount: 0,
      isActive: false,
    });
    await Promise.resolve();
    expect(queue.getSnapshot().items).toEqual([]);
  });
});
