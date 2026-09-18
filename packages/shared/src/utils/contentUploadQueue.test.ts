import { describe, expect, it, vi } from "vitest";
import type {
  ContentUpload,
  ContentUploadSession,
  ContentUploadWaitOptions,
} from "@lumoralingo/api";

import {
  ContentUploadQueue,
  type ContentUploadQueueExecutionOptions,
} from "./contentUploadQueue";

type Source = { name: string };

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

  it("reports byte progress and pauses an audiobook between attempts", async () => {
    const second = deferred<ContentUpload>();
    const options: ContentUploadQueueExecutionOptions[] = [];
    const executor = vi.fn(
      (
        _source: Source & { contentKind: "audiobook" },
        runOptions: ContentUploadQueueExecutionOptions,
      ) => {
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
        contentKind: "audiobook" as const,
        inputKind: "file" as const,
        totalSizeBytes: 100,
      },
    ]);

    options[0]?.onSession?.(session());
    options[0]?.onProgress?.(40, 100);
    expect(queue.getSnapshot().items[0]).toMatchObject({
      phase: "uploading",
      committedSizeBytes: 40,
      totalSizeBytes: 100,
      session: { session_id: "session-1" },
    });
    expect(queue.pause(id)).toBe(true);
    expect(queue.getSnapshot().items[0]?.phase).toBe("paused");
    expect(queue.resume(id)).toBe(true);

    await vi.waitFor(() => expect(executor).toHaveBeenCalledTimes(2));
    expect(options[1]?.session?.session_id).toBe("session-1");
    second.resolve(upload("ready", { content_kind: "audiobook" }));
    await vi.waitFor(() =>
      expect(queue.getSnapshot().items[0]?.phase).toBe("ready"),
    );
  });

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
