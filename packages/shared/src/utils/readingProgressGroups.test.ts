import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  ContentProgressResponse,
  ReadingProgressResolution,
  ReadingProgressResolutionRequest,
} from "@noquitlingo/api";
import { createCacheScope } from "../clientCache/identity";
import { createReadingProgressBinding } from "./readingProgressBinding";
import {
  prepareReadingProgressReplay,
  readReadingProgressOutbox,
  writeReadingProgressOutbox,
  type ReadingProgressSnapshot,
  type ReadingProgressStorage,
} from "./readingProgressOutbox";
import {
  planReadingProgressReplay,
  replayReadingProgressGroup,
} from "./readingProgressGroups";
import { recoverReadingProgressConfirmations } from "./readingProgressConfirmation";

const rows = new Map<string, string>();
const storage = {
  getItem: vi.fn(async (key: string) => rows.get(key) ?? null),
  setItem: vi.fn(async (key: string, raw: string) => {
    rows.set(key, raw);
  }),
  removeItem: vi.fn(async (key: string) => {
    rows.delete(key);
  }),
  readReadingProgressKeys: vi.fn(() => [...rows.keys()]),
} satisfies ReadingProgressStorage;
let current = true;
const binding = createReadingProgressBinding(
  createCacheScope("https://reader.test", "a"),
  () => current,
);
const other = createReadingProgressBinding(
  createCacheScope("https://reader.test", "b"),
  () => true,
);
const signal = () => new AbortController().signal;
const oldId = "epub:book@u2:4",
  firstId = "epub:book@u8:8",
  secondId = "epub:book@u8:9";
const request = (sourceId = oldId, index = 70) => ({
  source_type: "epub" as const,
  source_id: sourceId,
  anchor: { kind: "sentence" as const, index },
});
const write = (sourceId = oldId, index = 70) =>
  writeReadingProgressOutbox(storage, binding, request(sourceId, index));
const read = (sourceId = oldId) =>
  readReadingProgressOutbox(storage, binding, "epub", sourceId);
function mapping(
  value: ReadingProgressResolutionRequest,
): ReadingProgressResolution {
  const sourceId =
    value.source_id === oldId
      ? value.anchor.index < 40
        ? firstId
        : secondId
      : value.source_id;
  const anchor = {
    ...value.anchor,
    index:
      value.source_id === oldId && value.anchor.index >= 40
        ? value.anchor.index - 40
        : value.anchor.index,
  };
  return {
    source_type: "epub",
    requested_source_id: value.source_id,
    source_id: sourceId,
    anchor,
    total: 100,
    content_version: "a".repeat(64),
    progress_version: "b".repeat(64),
    progress: {
      source_type: "epub",
      source_id: sourceId,
      anchor: null,
      is_completed: false,
    },
  };
}
const resolve = vi.fn(async (value: ReadingProgressResolutionRequest) =>
  mapping(value),
);
const response: ContentProgressResponse & { is_completed: boolean } = {
  source_type: "epub",
  source_id: secondId,
  anchor: { kind: "sentence", index: 35 },
  updated_at: "2026-09-08T12:00:00Z",
  is_completed: false,
};
const send = vi.fn(async () => response);
const plan = () =>
  planReadingProgressReplay({
    storage,
    binding,
    sourceType: "epub",
    resolve,
    signal: signal(),
  });
const confirmedKeys = () =>
  [...rows.keys()].filter((key) =>
    key.startsWith("lumoralingo:content-progress-confirmed:"),
  );
async function replay() {
  const planned = await plan();
  const group = planned.groups.find((group) => group.sourceId === secondId)!;
  return replayReadingProgressGroup({
    storage,
    binding,
    send,
    plan: planned,
    group,
    signal: signal(),
  });
}
async function seedGroup() {
  const older = await write();
  const winner = await write(secondId, 35);
  return { older, winner };
}
function replaceRaw(
  receipt: ReadingProgressSnapshot,
  fields: Record<string, unknown>,
) {
  rows.set(
    receipt.key,
    JSON.stringify({ ...JSON.parse(receipt.raw), ...fields }),
  );
}

beforeEach(() => {
  rows.clear();
  current = true;
  vi.clearAllMocks();
});

describe("Reading canonical replay groups", () => {
  it("never uses wall-clock order across independent runtimes", async () => {
    const { older, winner } = await seedGroup();
    replaceRaw(older, {
      write_id: "device-a:1",
      saved_at: "2030-01-01T00:00:00Z",
    });
    replaceRaw(winner, {
      write_id: "device-b:1",
      saved_at: "2020-01-01T00:00:00Z",
    });
    expect((await plan()).groups[0].conflict).toBe("ambiguous-order");
    expect(send).not.toHaveBeenCalled();
  });
  it("does not silently choose between aliases that reuse the same supposedly unique write identity", async () => {
    const { older, winner } = await seedGroup();
    replaceRaw(older, { write_id: winner.writeId });
    expect((await plan()).groups[0].conflict).toBe("ambiguous-order");
    expect(send).not.toHaveBeenCalled();
  });
  it("an empty insecure-origin outbox needs no atomic mutation and does not block ordinary online opening", async () => {
    const planned = await planReadingProgressReplay({
      storage: { ...storage, canCompareReadingProgress: () => false },
      binding,
      sourceType: "epub",
      signal: signal(),
      resolve,
    });
    expect(planned.groups).toEqual([]);
    expect(resolve).not.toHaveBeenCalled();
  });

  it("rejects an incomplete snapshot if a new alias appears while resolving", async () => {
    await seedGroup();
    resolve.mockImplementationOnce(async (value) => {
      await write("epub:book@u1:0", 10);
      return mapping(value);
    });
    await expect(plan()).rejects.toThrow("superseded");
    expect(send).not.toHaveBeenCalled();
    expect(rows.size).toBe(3);
    expect((await read(secondId))?.replayBasis).toBeNull();
  });

  it("cancels a mapping peer on the first failure instead of issuing the remaining queued reads", async () => {
    for (let index = 0; index < 4; index++)
      await write(`epub:book:${index}`, index);
    let peerSignal: AbortSignal | undefined;
    const failedResolve = vi.fn(
      async (
        _value: ReadingProgressResolutionRequest,
        activeSignal: AbortSignal,
      ) => {
        if (failedResolve.mock.calls.length === 1)
          throw new Error("mapping unavailable");
        peerSignal = activeSignal;
        return await new Promise<ReadingProgressResolution>(() => {});
      },
    );
    await expect(
      planReadingProgressReplay({
        storage,
        binding,
        sourceType: "epub",
        signal: signal(),
        resolve: failedResolve,
      }),
    ).rejects.toThrow("mapping unavailable");
    expect(failedResolve).toHaveBeenCalledTimes(2);
    expect(peerSignal?.aborted).toBe(true);
    expect(rows.size).toBe(4);
  });

  it("bounds a stalled storage enumeration and never treats its late result as an empty outbox", async () => {
    await seedGroup();
    let release!: (keys: string[]) => void;
    const stalled: ReadingProgressStorage = {
      ...storage,
      readReadingProgressKeys: () =>
        new Promise<string[]>((done) => {
          release = done;
        }),
    };
    vi.useFakeTimers();
    try {
      const result = planReadingProgressReplay({
        storage: stalled,
        binding,
        sourceType: "epub",
        signal: signal(),
        resolve,
      }).catch((error: unknown) => error);
      await vi.advanceTimersByTimeAsync(45_001);
      expect(await result).toMatchObject({ code: "network.timeout" });
      release([...rows.keys()]);
      await vi.advanceTimersByTimeAsync(0);
      expect(resolve).not.toHaveBeenCalled();
      expect(send).not.toHaveBeenCalled();
      expect(rows.size).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("uses the same conditional owner for plain text without renaming its source type", async () => {
    const id = "plain_text:document:0";
    await writeReadingProgressOutbox(storage, binding, {
      ...request(id, 12),
      source_type: "plain_text",
    });
    const planned = await planReadingProgressReplay({
      storage,
      binding,
      sourceType: "plain_text",
      signal: signal(),
      resolve: async (value) => ({
        ...mapping(value),
        source_type: "plain_text",
        progress: {
          source_type: "plain_text",
          source_id: id,
          anchor: null,
          is_completed: false,
        },
      }),
    });
    const plainSend = vi.fn(async () => ({
      ...response,
      source_type: "plain_text",
      source_id: id,
      anchor: { kind: "sentence" as const, index: 12 },
    }));
    await replayReadingProgressGroup({
      storage,
      binding,
      send: plainSend,
      plan: planned,
      group: planned.groups[0],
      signal: signal(),
    });
    expect(plainSend.mock.calls).toHaveLength(1);
    expect(rows.size).toBe(0);
  });

  it("maps original anchors, groups aliases, and never redirects an explicit different unit", async () => {
    const { older, winner } = await seedGroup();
    const separate = await write(firstId, 10);
    await writeReadingProgressOutbox(
      storage,
      other,
      request("epub:private:0", 8),
    );
    const planned = await plan();
    expect(planned.groups).toHaveLength(2);
    const target = planned.groups.find((group) => group.sourceId === secondId)!;
    expect(target.members.map(({ receipt }) => receipt.key)).toEqual([
      older.key,
      winner.key,
    ]);
    expect(target.winner.receipt.key).toBe(winner.key);
    expect(target.conflict).toBeNull();
    expect(
      planned.groups.find((group) => group.sourceId === firstId)?.winner
        .receipt,
    ).toEqual(separate);
    expect(resolve.mock.calls.map(([value]) => value)).toContainEqual(
      request(oldId, 70),
    );
    expect(
      resolve.mock.calls.some(([value]) => value.source_id.includes("private")),
    ).toBe(false);
    await replayReadingProgressGroup({
      storage,
      binding,
      send,
      plan: planned,
      group: target,
      signal: signal(),
    });
    expect(send).toHaveBeenCalledWith(
      {
        ...request(secondId, 35),
        content_version: "a".repeat(64),
        progress_version: "b".repeat(64),
      },
      expect.any(AbortSignal),
    );
    expect(await read()).toBeNull();
    expect(await read(secondId)).toBeNull();
    expect(await read(firstId)).toEqual(separate);
    expect(confirmedKeys()).toEqual([]);
    expect(
      storage.setItem.mock.calls.some(([key]) =>
        key.includes("content-progress-confirmed"),
      ),
    ).toBe(true);
  });

  it("the same old source ID with an earlier anchor maps to another canonical group", async () => {
    await write(oldId, 10);
    const planned = await plan();
    expect(planned.groups.map((group) => group.sourceId)).toEqual([firstId]);
    expect(planned.groups[0].winner.resolution?.anchor.index).toBe(10);
    expect(send).not.toHaveBeenCalled();
  });

  it("follows every enumeration page without touching another account or PDF progress", async () => {
    for (let index = 0; index < 103; index++)
      await write(`epub:book:${index}`, index % 100);
    await writeReadingProgressOutbox(storage, binding, {
      ...request("pdf:book:0", 2),
      source_type: "pdf",
      anchor: { kind: "page", index: 2 },
    });
    const planned = await plan();
    expect(planned.observed).toHaveLength(104);
    expect(planned.groups).toHaveLength(103);
    expect(resolve).toHaveBeenCalledTimes(103);
    expect(rows.size).toBe(104);
  });

  it("same-runtime counter ordering survives clock rollback across alias keys", async () => {
    const { older, winner } = await seedGroup();
    replaceRaw(older, { saved_at: "2026-09-09T00:00:00Z" });
    replaceRaw(winner, { saved_at: "2026-09-08T00:00:00Z" });
    expect((await plan()).groups[0].winner.receipt.key).toBe(winner.key);
  });

  it.each([null, "2026-09-08T00:00:00Z"])(
    "unknown/tied cross-runtime ordering is explicit, not chosen by source ID: %s",
    async (savedAt) => {
      const { older, winner } = await seedGroup();
      replaceRaw(older, { saved_at: savedAt, write_id: "process-a:1" });
      replaceRaw(winner, {
        saved_at: "2026-09-08T00:00:00Z",
        write_id: "process-b:1",
      });
      const planned = await plan();
      expect(planned.groups[0].conflict).toBe("ambiguous-order");
      await expect(
        replayReadingProgressGroup({
          storage,
          binding,
          send,
          plan: planned,
          group: planned.groups[0],
          signal: signal(),
        }),
      ).rejects.toThrow("needs resolution");
      expect(send).not.toHaveBeenCalled();
      expect(rows.size).toBe(2);
    },
  );

  it("does not infer permission to overwrite an existing different server cursor from local timestamps", async () => {
    await write(secondId, 35);
    resolve.mockImplementationOnce(async (value) => ({
      ...mapping(value),
      progress: {
        ...response,
        anchor: { kind: "sentence", index: 2 },
        updated_at: "2000-01-01T00:00:00Z",
      },
    }));
    const planned = await plan();
    expect(planned.groups[0].conflict).toBe("remote-progress");
    expect((await read(secondId))?.replayBasis).toBeNull();
    expect(send).not.toHaveBeenCalled();
  });

  it("an already matching server cursor can be conditionally confirmed", async () => {
    await write(secondId, 35);
    resolve.mockImplementationOnce(async (value) => ({
      ...mapping(value),
      progress: response,
    }));
    await replay();
    expect(send).toHaveBeenCalledTimes(1);
    expect(await read(secondId)).toBeNull();
  });

  it("an older prepared member has an unknown outcome and is not silently superseded", async () => {
    const older = await write();
    await prepareReadingProgressReplay(
      storage,
      binding,
      older,
      mapping(request()),
      signal(),
    );
    await write(secondId, 35);
    expect((await plan()).groups[0].conflict).toBe("prepared-order");
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(rows.size).toBe(2);
  });

  it("lost ACK reuses the winner's frozen basis and does not resolve it again", async () => {
    await seedGroup();
    send.mockRejectedValueOnce(new Error("offline"));
    await expect(replay()).rejects.toThrow("offline");
    const frozen = (await read(secondId))!;
    expect(frozen.replayBasis).not.toBeNull();
    resolve.mockClear();
    await replay();
    expect(resolve.mock.calls.map(([value]) => value.source_id)).toEqual([
      oldId,
    ]);
    expect(send.mock.calls).toHaveLength(2);
    expect(rows.size).toBe(0);
  });

  it("a new alias arriving after planning prevents the first send", async () => {
    await seedGroup();
    const planned = await plan();
    await write("epub:book@u1:1", 12);
    await expect(
      replayReadingProgressGroup({
        storage,
        binding,
        send,
        plan: planned,
        group: planned.groups[0],
        signal: signal(),
      }),
    ).rejects.toThrow("superseded");
    expect(send).not.toHaveBeenCalled();
    expect(rows.size).toBe(3);
  });

  it("malformed business rows remain visible to the caller and are never discarded", async () => {
    await seedGroup();
    const malformed = binding.pendingKey("epub", "epub:broken:0");
    rows.set(malformed, "broken");
    const planned = await plan();
    expect(planned.invalidKeys).toEqual([malformed]);
    await expect(
      replayReadingProgressGroup({
        storage,
        binding,
        send,
        plan: planned,
        group: planned.groups[0],
        signal: signal(),
      }),
    ).rejects.toThrow("needs resolution");
    expect(rows.get(malformed)).toBe("broken");
    expect(send).not.toHaveBeenCalled();
  });

  it.each(["scope", "abort"])(
    "retirement during mapping cannot send or clean data: %s",
    async (kind) => {
      await seedGroup();
      const controller = new AbortController();
      resolve.mockImplementationOnce(async (value) => {
        if (kind === "scope") current = false;
        else controller.abort();
        return mapping(value);
      });
      await expect(
        planReadingProgressReplay({
          storage,
          binding,
          sourceType: "epub",
          resolve,
          signal: controller.signal,
        }),
      ).rejects.toThrow();
      expect(send).not.toHaveBeenCalled();
      expect(rows.size).toBe(2);
    },
  );

  it("invalid mapping of any unresolved alias cannot be treated as an empty unrelated group", async () => {
    await seedGroup();
    resolve.mockImplementationOnce(async (value) => ({
      ...mapping(value),
      requested_source_id: "epub:wrong:0",
    }));
    await expect(plan()).rejects.toThrow("Invalid reading replay resolution");
    expect(send).not.toHaveBeenCalled();
    expect(rows.size).toBe(2);
  });
  it("does not interpret a missing remote anchor as permission to overwrite an empty cursor", async () => {
    await seedGroup();
    resolve.mockImplementationOnce(async (value) => {
      const result = mapping(value);
      const { anchor: _anchor, ...progress } = result.progress;
      return { ...result, progress } as ReadingProgressResolution;
    });
    await expect(plan()).rejects.toThrow("Invalid reading replay resolution");
    expect(send).not.toHaveBeenCalled();
    expect(rows.size).toBe(2);
  });
});

describe("Durable grouped confirmation recovery", () => {
  it("confirmation disk failure deletes nothing, then safely retries the frozen network basis", async () => {
    await seedGroup();
    send.mockImplementationOnce(async () => {
      storage.setItem.mockRejectedValueOnce(new Error("disk full"));
      return response;
    });
    await expect(replay()).rejects.toThrow("disk full");
    expect(rows.size).toBe(2);
    expect(confirmedKeys()).toEqual([]);
    await replay();
    expect(rows.size).toBe(0);
  });

  it.each(["before-first", "after-first"])(
    "a crash %s cleanup is recovered without another HTTP write",
    async (when) => {
      const { older } = await seedGroup();
      send.mockImplementationOnce(async () => {
        storage.removeItem.mockImplementationOnce(async (key) => {
          expect(key).toBe(older.key);
          if (when === "after-first") rows.delete(key);
          throw new Error("process stopped");
        });
        return response;
      });
      await expect(replay()).rejects.toThrow("process stopped");
      expect(confirmedKeys()).toHaveLength(1);
      expect(await read(secondId)).not.toBeNull();
      const reopened = await plan();
      expect(reopened.groups).toEqual([]);
      expect(rows.size).toBe(0);
      expect(send).toHaveBeenCalledTimes(1);
    },
  );

  it("a winner replaced and separately acknowledged after a cleanup crash cannot resurrect old aliases", async () => {
    await seedGroup();
    send.mockImplementationOnce(async () => {
      storage.removeItem.mockRejectedValueOnce(new Error("stopped"));
      return response;
    });
    await expect(replay()).rejects.toThrow("stopped");
    await write(secondId, 80);
    rows.delete(binding.pendingKey("epub", secondId)); // Another view's successful online ACK.
    const reopened = await plan();
    expect(reopened.groups).toEqual([]);
    expect(rows.size).toBe(0);
    expect(send).toHaveBeenCalledTimes(1);
  });

  it("newer alias and canonical writes arriving during HTTP survive exact group cleanup", async () => {
    await seedGroup();
    send.mockImplementationOnce(async () => {
      await write(oldId, 80);
      await write(secondId, 90);
      return response;
    });
    await replay();
    expect((await read())?.request.anchor.index).toBe(80);
    expect((await read(secondId))?.request.anchor.index).toBe(90);
    expect(confirmedKeys()).toEqual([]);
    expect(rows.size).toBe(2);
  });

  it("validates every journal member before deleting any; foreign-scope injection is retained", async () => {
    await seedGroup();
    send.mockImplementationOnce(async () => {
      storage.removeItem.mockRejectedValueOnce(new Error("stopped"));
      return response;
    });
    await expect(replay()).rejects.toThrow("stopped");
    const key = confirmedKeys()[0],
      value = JSON.parse(rows.get(key)!);
    value.members.push({
      key: other.pendingKey("epub", oldId),
      raw: JSON.stringify(request()),
    });
    rows.set(key, JSON.stringify(value));
    storage.removeItem.mockClear();
    await expect(plan()).rejects.toThrow(
      "Invalid reading progress confirmation",
    );
    expect(storage.removeItem).not.toHaveBeenCalled();
    expect(rows.size).toBe(3);
  });

  it("other-account journals are not read or cleaned", async () => {
    const key =
      other.pendingPrefix.replace(
        "content-progress-pending",
        "content-progress-confirmed",
      ) + "broken";
    rows.set(key, "broken");
    await recoverReadingProgressConfirmations(storage, binding, signal());
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(rows.get(key)).toBe("broken");
  });

  it("does not clean when atomic comparison is unavailable", async () => {
    await seedGroup();
    send.mockImplementationOnce(async () => {
      storage.removeItem.mockRejectedValueOnce(new Error("stopped"));
      return response;
    });
    await expect(replay()).rejects.toThrow("stopped");
    storage.removeItem.mockClear();
    await expect(
      recoverReadingProgressConfirmations(
        { ...storage, canCompareReadingProgress: () => false },
        binding,
        signal(),
      ),
    ).rejects.toThrow("Atomic reading progress storage unavailable");
    expect(rows.size).toBe(3);
    expect(storage.removeItem).not.toHaveBeenCalled();
  });
});
