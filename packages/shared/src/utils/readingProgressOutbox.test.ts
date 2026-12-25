import { beforeEach, describe, expect, it, vi } from "vitest";
import { createCacheScope } from "../clientCache/identity";
import { createReadingProgressBinding } from "./readingProgressBinding";
import {
  acknowledgeReadingProgressOutbox,
  readReadingProgressOutbox,
  listReadingProgressOutbox,
  writeReadingProgressOutbox,
} from "./readingProgressOutbox";

const binding = createReadingProgressBinding(
  createCacheScope("https://reader.test", "account-a"),
  () => true,
);
const request = (index: number) => ({
  source_type: "epub",
  source_id: "epub:book:1",
  anchor: { kind: "sentence" as const, index },
});
const key = binding.pendingKey("epub", "epub:book:1");
const data = new Map<string, string>();
const storage = {
  getItem: vi.fn(async (key: string) => data.get(key) ?? null),
  setItem: vi.fn(async (key: string, value: string) => {
    data.set(key, value);
  }),
  removeItem: vi.fn(async (key: string) => {
    data.delete(key);
  }),
};

beforeEach(() => {
  data.clear();
  vi.clearAllMocks();
});

describe("Reading business outbox receipts", () => {
  it("freezes account/backend identity and rejects noncanonical scopes", () => {
    expect(key).toBe(
      "noquitlingo:content-progress-pending:v1:account-a:https%3A%2F%2Freader.test:epub:epub%3Abook%3A1",
    );
    expect(() =>
      createReadingProgressBinding(
        '["https://reader.test/","account-a"]',
        () => true,
      ),
    ).toThrow();
    expect(Object.isFrozen(binding)).toBe(true);
  });
  it("late acknowledgement preserves a newer write, even at the same coordinates", async () => {
    const first = await writeReadingProgressOutbox(
      storage,
      binding,
      request(8),
    );
    const second = await writeReadingProgressOutbox(
      storage,
      binding,
      request(8),
    );
    expect(second.raw).not.toBe(first.raw);
    await acknowledgeReadingProgressOutbox(storage, first);
    expect(data.get(key)).toBe(second.raw);
    await acknowledgeReadingProgressOutbox(storage, second);
    expect(data.has(key)).toBe(false);
  });
  it("serializes overlapping storage operations across tracker bindings", async () => {
    let release!: () => void;
    storage.setItem.mockImplementationOnce(async (key, value) => {
      await new Promise<void>((resolve) => {
        release = resolve;
      });
      data.set(key, value);
    });
    const first = writeReadingProgressOutbox(storage, binding, request(2));
    const nextBinding = createReadingProgressBinding(binding.scope, () => true);
    const second = writeReadingProgressOutbox(storage, nextBinding, request(9));
    const read = readReadingProgressOutbox(
      storage,
      nextBinding,
      "epub",
      "epub:book:1",
    );
    await Promise.resolve();
    await Promise.resolve();
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    release();
    const receipt = await first;
    await second;
    expect((await read)?.request.anchor.index).toBe(9);
    await acknowledgeReadingProgressOutbox(storage, receipt);
    expect(JSON.parse(data.get(key)!).anchor.index).toBe(9);
  });
  it("a rejected local write does not poison later operations", async () => {
    storage.setItem.mockRejectedValueOnce(new Error("disk full"));
    await expect(
      writeReadingProgressOutbox(storage, binding, request(2)),
    ).rejects.toThrow();
    const next = await writeReadingProgressOutbox(storage, binding, request(7));
    expect(data.get(key)).toBe(next.raw);
  });
  it.each([
    "broken-json",
    "null",
    JSON.stringify({ ...request(1), source_id: "epub:other:1" }),
    JSON.stringify(request(-1)),
    JSON.stringify(request(1.2)),
  ])(
    "ignores invalid pending records without deleting business data: %s",
    async (raw) => {
      data.set(key, raw);
      expect(
        await readReadingProgressOutbox(
          storage,
          binding,
          "epub",
          "epub:book:1",
        ),
      ).toBeNull();
      expect(data.get(key)).toBe(raw);
      expect(storage.removeItem).not.toHaveBeenCalled();
    },
  );
  it("can acknowledge an existing legacy record using its exact raw receipt", async () => {
    data.set(
      key,
      JSON.stringify({
        ...request(4),
        saved_at: "2026-09-08",
        attempt_count: 2,
      }),
    );
    const receipt = await readReadingProgressOutbox(
      storage,
      binding,
      "epub",
      "epub:book:1",
    );
    expect(receipt?.request).toEqual(request(4));
    await acknowledgeReadingProgressOutbox(storage, receipt!);
    expect(data.has(key)).toBe(false);
  });

  it("preserves document revisions and snapshots the request before an asynchronous write", async () => {
    const initial = {
      ...request(4),
      source_type: "pdf",
      source_id: "pdf:book:0",
      anchor: { kind: "page" as const, index: 4 },
      document_revision: "sha256:" + "a".repeat(64),
    };
    const writing = writeReadingProgressOutbox(storage, binding, initial);
    initial.anchor.index = 99;
    initial.source_id = "pdf:other:0";
    const receipt = await writing;
    expect(receipt.request).toEqual({
      ...initial,
      source_id: "pdf:book:0",
      anchor: { kind: "page", index: 4 },
    });
    const read = await readReadingProgressOutbox(
      storage,
      binding,
      "pdf",
      "pdf:book:0",
    );
    expect(read).toEqual(receipt);
    expect(read?.savedAt).toEqual(expect.any(String));
    expect(read?.writeId).toEqual(expect.any(String));
  });

  it("enumerates old and canonical IDs in bounded full-scope pages without reading other accounts", async () => {
    const old = await writeReadingProgressOutbox(storage, binding, {
      ...request(70),
      source_id: "epub:book@u2:4",
    });
    const newer = await writeReadingProgressOutbox(storage, binding, {
      ...request(30),
      source_id: "epub:book@u8:9",
    });
    const other = createReadingProgressBinding(
      createCacheScope("https://reader.test", "account-ab"),
      () => true,
    );
    const otherOrigin = createReadingProgressBinding(
      createCacheScope("https://another.test", "account-a"),
      () => true,
    );
    data.set(other.pendingKey("epub", "epub:private:0"), "private");
    data.set(otherOrigin.pendingKey("epub", "epub:private:0"), "private");
    storage.getItem.mockClear();
    const readKeys = () => [...data.keys()];
    const signal = new AbortController().signal;
    const first = await listReadingProgressOutbox(storage, binding, {
      readKeys,
      signal,
      limit: 1,
    });
    expect(first.receipts).toEqual([old]);
    expect(first.nextCursor).toBe(old.key);
    const second = await listReadingProgressOutbox(storage, binding, {
      readKeys,
      signal,
      limit: 1,
      cursor: first.nextCursor,
    });
    expect(second.receipts).toEqual([newer]);
    expect(second.nextCursor).toBeNull();
    expect(storage.getItem.mock.calls.map(([key]) => key)).toEqual([
      old.key,
      newer.key,
    ]);
    expect(storage.removeItem).not.toHaveBeenCalled();
  });

  it("reports malformed business records without deleting or silently truncating the page", async () => {
    const malformed = binding.pendingPrefix + "epub:%broken";
    data.set(malformed, "retain");
    data.set(key, "broken-json");
    const result = await listReadingProgressOutbox(storage, binding, {
      readKeys: () => [...data.keys()],
      signal: new AbortController().signal,
    });
    expect(result.receipts).toEqual([]);
    expect(result.invalidKeys.sort()).toEqual([key, malformed].sort());
    expect(result.nextCursor).toBeNull();
    expect(data.size).toBe(2);
    expect(storage.removeItem).not.toHaveBeenCalled();
  });

  it("waits for same-key pending writes before returning an enumerated receipt", async () => {
    data.set(key, JSON.stringify(request(1)));
    let release!: () => void;
    storage.setItem.mockImplementationOnce(async (key, raw) => {
      await new Promise<void>((done) => {
        release = done;
      });
      data.set(key, raw);
    });
    const writing = writeReadingProgressOutbox(storage, binding, request(7));
    const listing = listReadingProgressOutbox(storage, binding, {
      readKeys: () => [...data.keys()],
      signal: new AbortController().signal,
    });
    await Promise.resolve();
    await Promise.resolve();
    release();
    expect((await listing).receipts).toEqual([await writing]);
  });

  it("cannot publish old-scope results after key enumeration resumes", async () => {
    let current = true;
    const guard = createReadingProgressBinding(binding.scope, () => current);
    let release!: (keys: string[]) => void;
    const pending = listReadingProgressOutbox(storage, guard, {
      readKeys: () =>
        new Promise((done) => {
          release = done;
        }),
      signal: new AbortController().signal,
    });
    current = false;
    release([key]);
    await expect(pending).rejects.toThrow("retired");
    expect(storage.getItem).not.toHaveBeenCalled();
  });

  it("propagates disk failures instead of pretending the outbox is empty", async () => {
    data.set(key, JSON.stringify(request(1)));
    storage.getItem.mockRejectedValueOnce(new Error("disk failed"));
    await expect(
      listReadingProgressOutbox(storage, binding, {
        readKeys: () => [key],
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow("disk failed");
    expect(data.has(key)).toBe(true);
  });
});
