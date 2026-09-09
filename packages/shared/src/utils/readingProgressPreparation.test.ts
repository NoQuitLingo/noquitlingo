import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  ContentProgressResponse,
  ReadingProgressResolution,
  ReadingProgressResolutionRequest,
  ReadingProgressReplayRequest,
} from "@lumoralingo/api";
import { createCacheScope } from "../clientCache/identity";
import { CacheReadError } from "../clientCache/errors";
import { createReadingProgressBinding } from "./readingProgressBinding";
import {
  readReadingProgressOutbox,
  writeReadingProgressOutbox,
  type ReadingProgressStorage,
} from "./readingProgressOutbox";
import {
  createReadingProgressPreparer,
  ReadingProgressConflict,
} from "./readingProgressPreparation";

const oldId = "epub:book@u2:3",
  id = "epub:book@u8:5",
  otherId = "epub:book@u8:6";
const rows = new Map<string, string>();
let current: boolean, remoteIndex: number | null, revision: string;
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
const resolve = vi.fn(
  async (
    value: ReadingProgressResolutionRequest,
    _signal?: AbortSignal,
  ): Promise<ReadingProgressResolution> => ({
    requested_source_id: value.source_id,
    source_type: "epub",
    source_id: value.source_id === oldId ? id : value.source_id,
    anchor: {
      kind: "sentence",
      index:
        value.source_id === oldId
          ? value.anchor.index - 50
          : value.anchor.index,
    },
    total: 100,
    content_version: "a".repeat(64),
    progress_version: revision,
    progress: {
      source_type: "epub",
      source_id: value.source_id === oldId ? id : value.source_id,
      anchor:
        remoteIndex === null ? null : { kind: "sentence", index: remoteIndex },
      is_completed: false,
    },
  }),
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
const prepare = () =>
  createReadingProgressPreparer({ storage, binding, resolve, send });
async function conflict() {
  try {
    await prepare()(source, signal());
  } catch (error) {
    expect(error).toBeInstanceOf(ReadingProgressConflict);
    return error as ReadingProgressConflict;
  }
  throw new Error("Expected an explicit conflict");
}
beforeEach(() => {
  rows.clear();
  current = true;
  remoteIndex = null;
  revision = "b".repeat(64);
  vi.clearAllMocks();
});
afterEach(() => vi.useRealTimers());

it("opens an empty scope without making a progress request", async () => {
  expect(await prepare()(source, signal())).toBe(false);
  expect(resolve).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
it("leaves image-page EPUB progress to its own owner without blocking prose preparation", async () => {
  const receipt = await writeReadingProgressOutbox(storage, binding, {
    source_type: "epub",
    source_id: "epub:images@u8:0",
    anchor: { kind: "page", index: 2 },
  });
  expect(await prepare()(source, signal())).toBe(false);
  expect(rows.get(receipt.key)).toBe(receipt.raw);
  expect(resolve).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
it("resolves and replays original coordinates before allowing the matching canonical reader", async () => {
  await write();
  expect(await prepare()(source, signal())).toBe(true);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({
      source_id: oldId,
      anchor: { kind: "sentence", index: 55 },
    }),
    expect.any(AbortSignal),
  );
  expect(rows.size).toBe(0);
});
it("does not redirect or replay an unrelated canonical target", async () => {
  const receipt = await write();
  expect(await prepare()({ ...source, source_id: otherId }, signal())).toBe(
    false,
  );
  expect(rows.get(receipt.key)).toBe(receipt.raw);
  expect(send).not.toHaveBeenCalled();
});
it("retains both local aliases until an explicit keep-server decision is durably stored", async () => {
  const older = await write();
  await write(id, 7);
  remoteIndex = 2;
  const decision = await conflict();
  expect(decision.remoteIndex).toBe(2);
  expect(decision.candidates.map((value) => value.index)).toEqual([5, 7]);
  expect(rows.get(older.key)).toBe(older.raw);
  expect(send).not.toHaveBeenCalled();
  await decision.choose("remote", signal());
  expect(rows.size).toBe(0);
  expect(send).not.toHaveBeenCalled();
  expect(await prepare()(source, signal())).toBe(false);
});
it("choosing local creates a new frozen intent and never rewrites its original coordinates", async () => {
  const previous = await write();
  remoteIndex = 2;
  const decision = await conflict();
  revision = "c".repeat(64);
  let chosenRaw = "";
  send.mockImplementationOnce(async (value) => {
    chosenRaw = rows.get(previous.key)!;
    return {
      ...source,
      anchor: { kind: "sentence", index: 5 },
      updated_at: null,
    };
  });
  await decision.choose(0, signal());
  expect(JSON.parse(chosenRaw).write_id).not.toBe(previous.writeId);
  expect(JSON.parse(chosenRaw).replay_basis.progress_version).toBe(revision);
  expect(send).toHaveBeenCalledWith(
    expect.objectContaining({ ...request(), progress_version: revision }),
    expect.any(AbortSignal),
  );
  expect(rows.size).toBe(0);
});
it("a server CAS conflict becomes an explicit decision without silently refreshing and resending", async () => {
  const previous = await write();
  send.mockRejectedValueOnce({ status: 409 });
  const decision = await conflict();
  expect(decision.reason).toBe("server-changed");
  expect(send).toHaveBeenCalledTimes(1);
  const frozen = await readReadingProgressOutbox(
    storage,
    binding,
    "epub",
    oldId,
  );
  expect(frozen?.writeId).toBe(previous.writeId);
  expect(frozen?.replayBasis?.progress_version).toBe(revision);
  expect(frozen?.replayRejected).toBe(true);
  const reopened = await conflict();
  expect(reopened.reason).toBe("server-changed");
  expect(send).toHaveBeenCalledTimes(1);
  revision = "c".repeat(64);
  await decision.choose(0, signal());
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0]).toMatchObject({ progress_version: revision });
});
it("refreshing after a rejected explicit choice shows choices without another POST", async () => {
  await write();
  remoteIndex = 2;
  const first = await conflict();
  send.mockRejectedValueOnce({ status: 409 });
  await expect(first.choose(0, signal())).rejects.toBeInstanceOf(
    CacheReadError,
  );
  const refreshed = await conflict();
  expect(refreshed.reason).toBe("server-changed");
  expect(send).toHaveBeenCalledTimes(1);
  revision = "c".repeat(64);
  await refreshed.choose(0, signal());
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[1][0].progress_version).toBe(revision);
  expect(rows.size).toBe(0);
});
it("a stale decision cannot replace a newer pending write", async () => {
  await write();
  remoteIndex = 2;
  const decision = await conflict();
  const newer = await write(oldId, 60);
  resolve.mockClear();
  await expect(decision.choose(0, signal())).rejects.toBeInstanceOf(
    CacheReadError,
  );
  expect(rows.get(newer.key)).toBe(newer.raw);
  expect(resolve).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
it("a decision cannot clear pending state after its account/runtime leaves", async () => {
  const receipt = await write();
  remoteIndex = 2;
  const decision = await conflict();
  current = false;
  await expect(decision.choose("remote", signal())).rejects.toMatchObject({
    code: "obsolete",
  });
  expect(rows.get(receipt.key)).toBe(receipt.raw);
  expect(send).not.toHaveBeenCalled();
});
it("a changed alias mapping prevents discarding a formerly grouped intent", async () => {
  const receipt = await write();
  remoteIndex = 2;
  const decision = await conflict();
  const original = await resolve({ ...request() });
  resolve.mockResolvedValueOnce({
    ...original,
    source_id: otherId,
    progress: { ...original.progress, source_id: otherId },
  });
  await expect(decision.choose("remote", signal())).rejects.toMatchObject({
    code: "invalid-response",
  });
  expect(rows.get(receipt.key)).toBe(receipt.raw);
});
it("a rejected fresh comparison retains all business intents and preserves denial status", async () => {
  const receipt = await write();
  remoteIndex = 2;
  const decision = await conflict();
  resolve.mockRejectedValueOnce({ status: 403 });
  await expect(decision.choose("remote", signal())).rejects.toMatchObject({
    code: "forbidden",
  });
  expect(rows.get(receipt.key)).toBe(receipt.raw);
});
it("a partially applied keep-server decision recovers on reopen without reviving older aliases", async () => {
  await write();
  const winner = await write(id, 7);
  remoteIndex = 2;
  const realRemove = storage.removeItem;
  const broken = {
    ...storage,
    removeItem: vi.fn(async (key: string) => {
      if (key === winner.key) throw new Error("disk temporarily unavailable");
      await realRemove(key);
    }),
  };
  const pending = createReadingProgressPreparer({
    storage: broken,
    binding,
    resolve,
    send,
  });
  const decision = await pending(source, signal()).catch(
    (error) => error as ReadingProgressConflict,
  );
  if (!(decision instanceof ReadingProgressConflict))
    throw new Error("Expected conflict");
  await expect(decision.choose("remote", signal())).rejects.toBeInstanceOf(
    CacheReadError,
  );
  expect(
    [...rows.keys()].some((key) => key.includes("content-progress-confirmed")),
  ).toBe(true);
  resolve.mockClear();
  expect(await prepare()(source, signal())).toBe(false);
  expect(rows.size).toBe(0);
  expect(resolve).not.toHaveBeenCalled();
  expect(send).not.toHaveBeenCalled();
});
it("does not clean any pending member if recording the durable decision fails", async () => {
  const receipt = await write();
  remoteIndex = 2;
  const broken = {
    ...storage,
    setItem: async () => {
      throw new Error("full disk");
    },
  };
  const decision = await createReadingProgressPreparer({
    storage: broken,
    binding,
    resolve,
    send,
  })(source, signal()).catch((error) => error as ReadingProgressConflict);
  if (!(decision instanceof ReadingProgressConflict))
    throw new Error("Expected conflict");
  await expect(decision.choose("remote", signal())).rejects.toBeInstanceOf(
    CacheReadError,
  );
  expect(rows.get(receipt.key)).toBe(receipt.raw);
});
it("rechecks after ACK and surfaces a concurrent new alias instead of enabling stale tracking", async () => {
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
  const decision = await conflict();
  expect(decision.reason).toBe("remote-progress");
  expect(send).toHaveBeenCalledTimes(1);
  expect(
    await readReadingProgressOutbox(storage, binding, "epub", id),
  ).toMatchObject({ request: { anchor: { index: 8 } } });
});

it.each([
  undefined,
  { kind: "page", index: 2 },
  { kind: "sentence", index: -1 },
  { kind: "sentence", index: 0.5 },
])(
  "refuses a fresh decision with malformed remote anchor %j",
  async (anchor) => {
    const receipt = await write();
    remoteIndex = 2;
    const decision = await conflict();
    const original = await resolve(request());
    resolve.mockResolvedValueOnce({
      ...original,
      progress: { ...original.progress, anchor },
    } as ReadingProgressResolution);
    await expect(decision.choose("remote", signal())).rejects.toMatchObject({
      code: "invalid-response",
    });
    expect(rows.get(receipt.key)).toBe(receipt.raw);
    expect(send).not.toHaveBeenCalled();
  },
);
it("cancels a held comparison without replacing or deleting the device intent", async () => {
  const receipt = await write();
  remoteIndex = 2;
  const decision = await conflict();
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
  const pending = decision.choose(0, controller.signal);
  const rejected = expect(pending).rejects.toBeInstanceOf(CacheReadError);
  await started;
  controller.abort();
  await rejected;
  expect(requestSignal.aborted).toBe(true);
  expect(rows.get(receipt.key)).toBe(receipt.raw);
  expect(send).not.toHaveBeenCalled();
});
it.each(["missing-decision", "foreign-member", "missing-winner"])(
  "fails closed before any cleanup of a malformed remote journal (%s)",
  async (mode) => {
    const receipt = await write();
    const key =
      binding.pendingPrefix.replace(
        "content-progress-pending",
        "content-progress-confirmed",
      ) + `epub:${encodeURIComponent(id)}`;
    const other = createReadingProgressBinding(
      createCacheScope("https://reader.test", "b"),
      () => true,
    );
    const foreign = await writeReadingProgressOutbox(
      storage,
      other,
      request(id, 4),
    );
    const journal = {
      version: 2,
      decision: mode === "missing-decision" ? undefined : "remote",
      sourceType: "epub",
      sourceId: id,
      winnerKey: mode === "missing-winner" ? "missing" : receipt.key,
      members: [receipt, ...(mode === "foreign-member" ? [foreign] : [])].map(
        ({ key, raw }) => ({ key, raw }),
      ),
    };
    rows.set(key, JSON.stringify(journal));
    await expect(prepare()(source, signal())).rejects.toBeInstanceOf(
      CacheReadError,
    );
    expect(rows.get(receipt.key)).toBe(receipt.raw);
    expect(rows.get(foreign.key)).toBe(foreign.raw);
    expect(rows.has(key)).toBe(true);
    expect(send).not.toHaveBeenCalled();
  },
);
