import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ContentProgressResponse,
  ReadingProgressReplayRequest,
  ReadingProgressResolution,
} from "@lumoralingo/api";
import { createCacheScope } from "../clientCache/identity";
import { createReadingProgressBinding } from "./readingProgressBinding";
import {
  prepareReadingProgressReplay,
  readReadingProgressOutbox,
  writeReadingProgressOutbox,
} from "./readingProgressOutbox";
import { replayReadingProgressReceipt } from "./readingProgressReplay";

const rows = new Map<string, string>();
const storage = {
  getItem: vi.fn(async (key: string) => rows.get(key) ?? null),
  setItem: vi.fn(async (key: string, value: string) => {
    rows.set(key, value);
  }),
  removeItem: vi.fn(async (key: string) => {
    rows.delete(key);
  }),
};
let current = true;
const binding = createReadingProgressBinding(
  createCacheScope("https://reader.test", "a"),
  () => current,
);
const request = {
  source_type: "epub",
  source_id: "epub:book@u2:4",
  anchor: { kind: "sentence" as const, index: 70 },
};
const response = {
  source_type: "epub",
  source_id: "epub:book@u8:9",
  anchor: { kind: "sentence" as const, index: 30 },
  updated_at: "2026-09-08T12:00:00Z",
};
const resolution: ReadingProgressResolution = {
  ...response,
  source_type: "epub",
  requested_source_id: request.source_id,
  total: 60,
  content_version: "a".repeat(64),
  progress_version: "b".repeat(64),
  progress: { ...response, anchor: null, is_completed: false },
};
const resolve = vi.fn(async () => resolution);
const send = vi.fn<
  (
    request: ReadingProgressReplayRequest,
    signal: AbortSignal,
  ) => Promise<ContentProgressResponse>
>(async () => response);
const signal = () => new AbortController().signal;
const pending = () =>
  readReadingProgressOutbox(
    storage,
    binding,
    request.source_type,
    request.source_id,
  );
const replay = (
  receipt: Awaited<ReturnType<typeof writeReadingProgressOutbox>>,
  parent = signal(),
) =>
  replayReadingProgressReceipt({
    storage,
    binding,
    receipt,
    signal: parent,
    resolve,
    send,
  });

beforeEach(() => {
  rows.clear();
  current = true;
  vi.clearAllMocks();
});

describe("Conditional Reading receipt replay", () => {
  it("persists the compare basis before sending original coordinates; acknowledges mapped coordinates", async () => {
    const receipt = await writeReadingProgressOutbox(storage, binding, request);
    send.mockImplementationOnce(async () => {
      const saved = (await pending())!;
      expect(saved.replayBasis?.progress_version).toBe(
        resolution.progress_version,
      );
      expect(saved.writeId).toBe(receipt.writeId);
      expect(saved.savedAt).toBe(receipt.savedAt);
      expect(saved.request).toEqual(request);
      return response;
    });
    expect(await replay(receipt)).toEqual(response);
    expect(send).toHaveBeenCalledWith(
      {
        ...request,
        content_version: resolution.content_version,
        progress_version: resolution.progress_version,
      },
      expect.any(AbortSignal),
    );
    expect(await pending()).toBeNull();
  });

  it("lost acknowledgement retries the durable basis after reopen, without reading a newer basis", async () => {
    const receipt = await writeReadingProgressOutbox(storage, binding, request);
    send.mockRejectedValueOnce(new Error("connection lost"));
    await expect(replay(receipt)).rejects.toThrow("connection lost");
    const reopened = (await pending())!;
    expect(reopened.raw).not.toBe(receipt.raw);
    await replay(reopened);
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(send.mock.calls).toHaveLength(2);
    expect(send.mock.calls[1][0]).toEqual(send.mock.calls[0][0]);
    expect(await pending()).toBeNull();
  });

  it("conflicts retain the frozen receipt and never retry unconditionally", async () => {
    const receipt = await writeReadingProgressOutbox(storage, binding, request);
    send.mockRejectedValueOnce({ status: 409 });
    await expect(replay(receipt)).rejects.toEqual({ status: 409 });
    expect((await pending())?.replayBasis).not.toBeNull();
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("disk failure before first send retains the old record and sends nothing", async () => {
    const receipt = await writeReadingProgressOutbox(storage, binding, request);
    storage.setItem.mockRejectedValueOnce(new Error("disk full"));
    await expect(replay(receipt)).rejects.toThrow("disk full");
    expect((await pending())?.raw).toBe(receipt.raw);
    expect(send).not.toHaveBeenCalled();
  });

  it("does not prepare or send a receipt replaced while resolving", async () => {
    const receipt = await writeReadingProgressOutbox(storage, binding, request);
    resolve.mockImplementationOnce(async () => {
      await writeReadingProgressOutbox(storage, binding, {
        ...request,
        anchor: { kind: "sentence", index: 80 },
      });
      return resolution;
    });
    expect(await replay(receipt)).toBeNull();
    expect(send).not.toHaveBeenCalled();
    expect((await pending())?.request.anchor.index).toBe(80);
  });

  it("late confirmation preserves a newer pending write", async () => {
    const receipt = await writeReadingProgressOutbox(storage, binding, request);
    send.mockImplementationOnce(async () => {
      await writeReadingProgressOutbox(storage, binding, {
        ...request,
        anchor: { kind: "sentence", index: 80 },
      });
      return response;
    });
    await replay(receipt);
    expect((await pending())?.request.anchor.index).toBe(80);
  });

  it.each(["scope", "abort"])(
    "retired %s cannot acknowledge a late response",
    async (kind) => {
      const receipt = await writeReadingProgressOutbox(
        storage,
        binding,
        request,
      );
      const controller = new AbortController();
      send.mockImplementationOnce(async () => {
        if (kind === "scope") current = false;
        else controller.abort();
        return response;
      });
      await expect(replay(receipt, controller.signal)).rejects.toThrow();
      expect(rows.size).toBe(1);
    },
  );

  it("mismatched mapped acknowledgement cannot delete the original receipt", async () => {
    const receipt = await writeReadingProgressOutbox(storage, binding, request);
    send.mockResolvedValueOnce({
      ...response,
      anchor: { kind: "sentence", index: 70 },
    });
    await expect(replay(receipt)).rejects.toThrow("acknowledgement mismatch");
    expect(await pending()).not.toBeNull();
  });

  it("refuses invalid resolution and preserves malformed durable bases", async () => {
    const receipt = await writeReadingProgressOutbox(storage, binding, request);
    await expect(
      prepareReadingProgressReplay(
        storage,
        binding,
        receipt,
        { ...resolution, requested_source_id: "epub:other:0" },
        signal(),
      ),
    ).rejects.toThrow();
    expect((await pending())?.raw).toBe(receipt.raw);
    const raw = JSON.stringify({
      ...JSON.parse(receipt.raw),
      replay_basis: { progress_version: "broken" },
    });
    rows.set(receipt.key, raw);
    expect(await pending()).toBeNull();
    expect(rows.get(receipt.key)).toBe(raw);
  });

  it("bounds stalled disk reads and fences their late completion", async () => {
    const receipt = await writeReadingProgressOutbox(storage, binding, request);
    let release!: (value: string) => void;
    storage.getItem.mockImplementationOnce(
      () =>
        new Promise<string>((done) => {
          release = done;
        }),
    );
    vi.useFakeTimers();
    try {
      const result = replay(receipt).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(35_001);
      expect(await result).toMatchObject({ code: "network.timeout" });
      release(receipt.raw);
      await vi.advanceTimersByTimeAsync(0);
      expect(resolve).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(rows.get(receipt.key)).toBe(receipt.raw);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not send an already prepared receipt when atomic comparison is unavailable", async () => {
    const receipt = await writeReadingProgressOutbox(storage, binding, request);
    const prepared = (await prepareReadingProgressReplay(
      storage,
      binding,
      receipt,
      resolution,
      signal(),
    ))!;
    await expect(
      replayReadingProgressReceipt({
        storage: { ...storage, canCompareReadingProgress: () => false },
        binding,
        receipt: prepared,
        signal: signal(),
        resolve,
        send,
      }),
    ).rejects.toThrow("Atomic reading progress storage unavailable");
    expect(resolve).not.toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(rows.get(receipt.key)).toBe(prepared.raw);
  });
});
