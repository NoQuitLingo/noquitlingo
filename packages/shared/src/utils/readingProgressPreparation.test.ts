import { beforeEach, expect, it, vi } from "vitest";
import type {
  ContentProgressResponse,
  ReadingProgressResolution,
  ReadingProgressResolutionRequest,
  ReadingProgressReplayRequest,
} from "@noquitlingo/api";
import { createCacheScope } from "../clientCache/identity";
import { CacheReadError } from "../clientCache/errors";
import { createReadingProgressBinding } from "./readingProgressBinding";
import {
  writeReadingProgressOutbox,
  type ReadingProgressStorage,
} from "./readingProgressOutbox";
import { createReadingProgressPreparer } from "./readingProgressPreparation";

const oldId = "epub:book@u2:3",
  id = "epub:book@u8:5",
  otherId = "epub:book@u8:6";
const rows = new Map<string, string>();
let current: boolean, remoteIndex: number | null;
const binding = createReadingProgressBinding(
  createCacheScope("https://reader.test", "a"),
  () => current,
);
const storage: ReadingProgressStorage = {
  getItem: async (key) => rows.get(key) ?? null,
  setItem: async (key, raw) => {
    rows.set(key, raw);
  },
  removeItem: async (key) => {
    rows.delete(key);
  },
  readReadingProgressKeys: () => [...rows.keys()],
};
const request = (sourceId = oldId, index = 55) => ({
  source_type: "epub" as const,
  source_id: sourceId,
  anchor: { kind: "sentence" as const, index },
});
const source = { source_type: "epub" as const, source_id: id };
const write = (sourceId = oldId, index = 55) =>
  writeReadingProgressOutbox(storage, binding, request(sourceId, index));
const signal = () => new AbortController().signal;
const resolution = (
  value: ReadingProgressResolutionRequest,
): ReadingProgressResolution => ({
  requested_source_id: value.source_id,
  source_type: "epub",
  source_id: value.source_id === oldId ? id : value.source_id,
  anchor: {
    kind: "sentence",
    index:
      value.source_id === oldId ? value.anchor.index - 50 : value.anchor.index,
  },
  total: 100,
  content_version: "a".repeat(64),
  progress_version: "b".repeat(64),
  progress: {
    source_type: "epub",
    source_id: value.source_id === oldId ? id : value.source_id,
    anchor:
      remoteIndex === null ? null : { kind: "sentence", index: remoteIndex },
    is_completed: false,
  },
});
const resolve = vi.fn(
  async (value: ReadingProgressResolutionRequest, _signal?: AbortSignal) =>
    resolution(value),
);
const send = vi.fn(
  async (
    value: ReadingProgressReplayRequest,
  ): Promise<ContentProgressResponse> => {
    remoteIndex =
      value.source_id === oldId ? value.anchor.index - 50 : value.anchor.index;
    return {
      ...source,
      anchor: { kind: "sentence", index: remoteIndex },
      updated_at: null,
    };
  },
);
const prepare = (adapter = storage) =>
  createReadingProgressPreparer({ storage: adapter, binding, resolve, send });
beforeEach(() => {
  rows.clear();
  current = true;
  remoteIndex = null;
  vi.clearAllMocks();
});

it("opens an empty scope without HTTP", async () => {
  expect(await prepare()(source, signal())).toBe(false);
  expect(resolve).not.toHaveBeenCalled();
});
it("leaves page EPUB progress to its owner", async () => {
  const receipt = await writeReadingProgressOutbox(storage, binding, {
    source_type: "epub",
    source_id: "epub:images@u8:0",
    anchor: { kind: "page", index: 2 },
  });
  expect(await prepare()(source, signal())).toBe(false);
  expect(rows.get(receipt.key)).toBe(receipt.raw);
  expect(resolve).not.toHaveBeenCalled();
});
it("maps old coordinates before replay and only opens the requested canonical target", async () => {
  const receipt = await write();
  expect(await prepare()({ ...source, source_id: otherId }, signal())).toBe(
    false,
  );
  expect(rows.get(receipt.key)).toBe(receipt.raw);
  expect(send).not.toHaveBeenCalled();
  expect(await prepare()(source, signal())).toBe(true);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining(request()),
    expect.any(AbortSignal),
  );
  expect(rows.size).toBe(0);
});
it("automatically keeps the server and retires both conflicting aliases", async () => {
  await write();
  await write(id, 7);
  remoteIndex = 2;
  expect(await prepare()(source, signal())).toBe(true);
  expect(rows.size).toBe(0);
  expect(send).not.toHaveBeenCalled();
  expect(await prepare()(source, signal())).toBe(false);
});
it("retires a CAS rejection without refreshing its basis and resending", async () => {
  await write();
  send.mockImplementationOnce(async () => {
    remoteIndex = 2;
    throw { status: 409 };
  });
  expect(await prepare()(source, signal())).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  expect(rows.size).toBe(0);
  expect(await prepare()(source, signal())).toBe(false);
});
it("retains offline receipts rather than treating network failure as a server choice", async () => {
  const receipt = await write();
  resolve.mockRejectedValueOnce(new Error("offline"));
  await expect(prepare()(source, signal())).rejects.toMatchObject({
    code: "unavailable",
  });
  expect(rows.get(receipt.key)).toBe(receipt.raw);
  expect(send).not.toHaveBeenCalled();
});
it("a concurrent local save cannot be retired by an older resolution", async () => {
  await write();
  remoteIndex = 2;
  let newer!: Awaited<ReturnType<typeof write>>;
  resolve.mockImplementationOnce(async (value) => resolution(value));
  resolve.mockImplementationOnce(async (value) => {
    newer = await write(oldId, 60);
    return resolution(value);
  });
  await expect(prepare()(source, signal())).rejects.toBeInstanceOf(
    CacheReadError,
  );
  expect(rows.get(newer.key)).toBe(newer.raw);
  expect(send).not.toHaveBeenCalled();
});
it("an account change during resolution cannot clear pending state", async () => {
  const receipt = await write();
  remoteIndex = 2;
  resolve.mockImplementationOnce(async (value) => {
    current = false;
    return resolution(value);
  });
  await expect(prepare()(source, signal())).rejects.toMatchObject({
    code: "obsolete",
  });
  expect(rows.get(receipt.key)).toBe(receipt.raw);
});
it("rechecks alias identity before automatic retirement", async () => {
  const receipt = await write();
  remoteIndex = 2;
  resolve.mockImplementationOnce(async (value) => resolution(value));
  resolve.mockImplementationOnce(async (value) => ({
    ...resolution(value),
    source_id: otherId,
    progress: { ...resolution(value).progress, source_id: otherId },
  }));
  await expect(prepare()(source, signal())).rejects.toMatchObject({
    code: "invalid-response",
  });
  expect(rows.get(receipt.key)).toBe(receipt.raw);
});
it.each([401, 403, 404])(
  "preserves access denial %s and the device receipts",
  async (status) => {
    const receipt = await write();
    remoteIndex = 2;
    resolve.mockImplementationOnce(async (value) => resolution(value));
    resolve.mockRejectedValueOnce({ status });
    await expect(prepare()(source, signal())).rejects.toMatchObject({
      code:
        status === 401
          ? "unauthorized"
          : status === 403
            ? "forbidden"
            : "not-found",
    });
    expect(rows.get(receipt.key)).toBe(receipt.raw);
  },
);
it("recovers partial retirement on reopen without reviving old aliases", async () => {
  await write();
  const winner = await write(id, 7);
  remoteIndex = 2;
  await expect(
    prepare({
      ...storage,
      removeItem: async (key) => {
        if (key === winner.key) throw new Error("disk unavailable");
        await storage.removeItem(key);
      },
    })(source, signal()),
  ).rejects.toBeInstanceOf(CacheReadError);
  expect(
    [...rows.keys()].some((key) => key.includes("content-progress-confirmed")),
  ).toBe(true);
  resolve.mockClear();
  expect(await prepare()(source, signal())).toBe(false);
  expect(rows.size).toBe(0);
  expect(resolve).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
it("does not delete anything if recording reconciliation fails", async () => {
  const receipt = await write();
  remoteIndex = 2;
  await expect(
    prepare({
      ...storage,
      setItem: async () => {
        throw new Error("disk full");
      },
    })(source, signal()),
  ).rejects.toBeInstanceOf(CacheReadError);
  expect(rows.get(receipt.key)).toBe(receipt.raw);
});
it("rechecks a concurrent new alias after ACK instead of activating stale tracking", async () => {
  await write();
  send.mockImplementationOnce(async () => {
    await write(id, 8);
    remoteIndex = 5;
    return {
      ...source,
      anchor: { kind: "sentence", index: 5 },
      updated_at: null,
    };
  });
  expect(await prepare()(source, signal())).toBe(true);
  expect(send).toHaveBeenCalledTimes(1);
  expect(rows.size).toBe(0);
});
it.each([
  undefined,
  { kind: "page", index: 2 },
  { kind: "sentence", index: -1 },
  { kind: "sentence", index: 0.5 },
])("refuses malformed server anchor %j before retirement", async (anchor) => {
  const receipt = await write();
  remoteIndex = 2;
  resolve.mockImplementationOnce(async (value) => resolution(value));
  resolve.mockImplementationOnce(
    async (value) =>
      ({
        ...resolution(value),
        progress: { ...resolution(value).progress, anchor },
      }) as ReadingProgressResolution,
  );
  await expect(prepare()(source, signal())).rejects.toMatchObject({
    code: "invalid-response",
  });
  expect(rows.get(receipt.key)).toBe(receipt.raw);
});
it("cancels a held comparison without deleting device intent", async () => {
  const receipt = await write();
  remoteIndex = 2;
  let start!: () => void;
  const started = new Promise<void>((done) => {
    start = done;
  });
  let requestSignal!: AbortSignal;
  resolve.mockImplementationOnce((_request, activeSignal) => {
    requestSignal = activeSignal!;
    start();
    return new Promise(() => {});
  });
  const controller = new AbortController();
  const rejected = expect(
    prepare()(source, controller.signal),
  ).rejects.toMatchObject({ name: "AbortError" });
  await started;
  controller.abort();
  await rejected;
  expect(requestSignal.aborted).toBe(true);
  expect(rows.get(receipt.key)).toBe(receipt.raw);
});
it.each(["missing-decision", "foreign-member", "missing-winner"])(
  "fails closed on malformed confirmation journal (%s)",
  async (mode) => {
    const receipt = await write();
    const key =
      binding.pendingPrefix.replace(
        "content-progress-pending",
        "content-progress-confirmed",
      ) + `epub:${encodeURIComponent(id)}`;
    const foreignBinding = createReadingProgressBinding(
      createCacheScope("https://reader.test", "b"),
      () => true,
    );
    const foreign = await writeReadingProgressOutbox(
      storage,
      foreignBinding,
      request(id, 4),
    );
    rows.set(
      key,
      JSON.stringify({
        version: 2,
        decision: mode === "missing-decision" ? undefined : "remote",
        sourceType: "epub",
        sourceId: id,
        winnerKey: mode === "missing-winner" ? "missing" : receipt.key,
        members: [receipt, ...(mode === "foreign-member" ? [foreign] : [])].map(
          ({ key, raw }) => ({ key, raw }),
        ),
      }),
    );
    await expect(prepare()(source, signal())).rejects.toBeInstanceOf(
      CacheReadError,
    );
    expect(rows.get(receipt.key)).toBe(receipt.raw);
    expect(rows.get(foreign.key)).toBe(foreign.raw);
    expect(rows.has(key)).toBe(true);
  },
);
