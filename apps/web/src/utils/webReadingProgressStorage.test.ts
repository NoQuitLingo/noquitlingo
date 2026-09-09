import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getWebReadingProgressStorage } from "./webReadingProgressStorage";

const key =
  "lumoralingo:content-progress-pending:v1:a:https%3A%2F%2Freader.test:epub:epub%3Abook%3A1";
const raw = (sequence: number, index = sequence) =>
  JSON.stringify({
    source_type: "epub",
    source_id: "epub:book:1",
    anchor: { kind: "sentence", index },
    saved_at: "2026-09-08T12:00:00.000Z",
    write_id: `process:${sequence}`,
  });
let rows: Map<string, string>;
let native: Storage;
beforeEach(() => {
  rows = new Map();
  native = {
    get length() {
      return rows.size;
    },
    key: (index) => [...rows.keys()][index] ?? null,
    getItem: (key) => rows.get(key) ?? null,
    setItem: vi.fn((key, value) => {
      rows.set(key, value);
    }),
    removeItem: vi.fn((key) => {
      rows.delete(key);
    }),
    clear: () => rows.clear(),
  };
  vi.stubGlobal("window", { localStorage: native });
});
afterEach(() => vi.unstubAllGlobals());

it("stages synchronously, orders same-tick sequences numerically, and exposes one logical receipt", () => {
  const storage = getWebReadingProgressStorage();
  storage.stageReadingProgressWrite!(key, raw(9));
  storage.stageReadingProgressWrite!(key, raw(10));
  expect(native.getItem(key)).toBeNull();
  expect(storage.getItem(key)).toBe(raw(10));
  expect(storage.readReadingProgressKeys!()).toEqual([key]);
});

it("preserves later intent in the same runtime when the wall clock moves backwards", () => {
  const storage = getWebReadingProgressStorage();
  storage.stageReadingProgressWrite!(key, raw(9));
  const later = JSON.stringify({
    ...JSON.parse(raw(10)),
    saved_at: "2026-09-07T12:00:00.000Z",
  });
  storage.stageReadingProgressWrite!(key, later);
  expect(storage.getItem(key)).toBe(later);
});

it("compares runtime heads consistently and never resurrects an earlier same-runtime cursor", async () => {
  const storage = getWebReadingProgressStorage();
  const afterRollback = JSON.stringify({
    ...JSON.parse(raw(10)),
    saved_at: "2026-09-08T11:00:00.000Z",
  });
  const peer = JSON.stringify({
    ...JSON.parse(raw(1)),
    write_id: "peer:1",
    saved_at: "2026-09-08T11:30:00.000Z",
  });
  storage.stageReadingProgressWrite!(key, raw(9));
  storage.stageReadingProgressWrite!(key, afterRollback);
  storage.stageReadingProgressWrite!(key, peer);
  expect(storage.getItem(key)).toBe(peer);
  await storage.commitReadingProgressWrite!(key, peer);
  expect(storage.getItem(key)).toBe(peer);
  expect(rows.size).toBe(1);
});

it("consolidation keeps an immutable peer write that arrives after its snapshot", async () => {
  const storage = getWebReadingProgressStorage();
  storage.stageReadingProgressWrite!(key, raw(1));
  vi.mocked(native.setItem).mockImplementationOnce((target, value) => {
    storage.stageReadingProgressWrite!(key, raw(2));
    rows.set(target, value);
  });
  await storage.commitReadingProgressWrite!(key, raw(1));
  expect(native.getItem(key)).toBe(raw(1));
  expect(storage.getItem(key)).toBe(raw(2));
});

it("an older queued consolidation cannot replace or resurrect a newer acknowledged write", async () => {
  const storage = getWebReadingProgressStorage();
  storage.stageReadingProgressWrite!(key, raw(1));
  storage.stageReadingProgressWrite!(key, raw(2));
  await storage.commitReadingProgressWrite!(key, raw(2));
  expect(storage.getItem(key)).toBe(raw(2));
  expect(await storage.removeReadingProgressIfEqual!(key, raw(1))).toBe(false);
  expect(await storage.removeReadingProgressIfEqual!(key, raw(2))).toBe(true);
  await storage.commitReadingProgressWrite!(key, raw(1));
  expect(storage.getItem(key)).toBeNull();
});

it("acknowledgement never deletes an immutable peer write staged after its snapshot", async () => {
  const storage = getWebReadingProgressStorage();
  storage.stageReadingProgressWrite!(key, raw(1));
  await storage.commitReadingProgressWrite!(key, raw(1));
  vi.mocked(native.removeItem).mockImplementationOnce((key) => {
    storage.stageReadingProgressWrite!(key, raw(2));
    rows.delete(key);
  });
  expect(await storage.removeReadingProgressIfEqual!(key, raw(1))).toBe(true);
  expect(storage.getItem(key)).toBe(raw(2));
});

it("preserves a frozen basis over a duplicate stage of the same write ID", async () => {
  const storage = getWebReadingProgressStorage();
  storage.stageReadingProgressWrite!(key, raw(1));
  await storage.commitReadingProgressWrite!(key, raw(1));
  const prepared = JSON.stringify({
    ...JSON.parse(raw(1)),
    replay_basis: { content_version: "a".repeat(64) },
  });
  storage.setItem(key, prepared);
  storage.stageReadingProgressWrite!(key, raw(1));
  expect(storage.getItem(key)).toBe(prepared);
  await storage.commitReadingProgressWrite!(key, raw(1));
  expect(native.getItem(key)).toBe(prepared);
});

it("preserves malformed journal rows and never adopts their claimed source identity", () => {
  const storage = getWebReadingProgressStorage();
  const corrupt = `${key}:write:broken`;
  native.setItem(corrupt, "broken-json");
  const foreign = `${key}:write:process%3A1`;
  native.setItem(
    foreign,
    JSON.stringify({ ...JSON.parse(raw(1)), source_id: "epub:other:0" }),
  );
  expect(storage.getItem(key)).toBeNull();
  expect(storage.readReadingProgressKeys!()).toEqual([corrupt, foreign]);
  expect(rows.size).toBe(2);
});

it("a failed consolidation retains the durable stage, while a failed stage throws before queuing", async () => {
  const storage = getWebReadingProgressStorage();
  storage.stageReadingProgressWrite!(key, raw(1));
  vi.mocked(native.setItem).mockImplementationOnce(() => {
    throw new Error("disk full");
  });
  expect(() => storage.commitReadingProgressWrite!(key, raw(1))).toThrow(
    "disk full",
  );
  expect(storage.getItem(key)).toBe(raw(1));
  vi.mocked(native.setItem).mockImplementationOnce(() => {
    throw new Error("disk full");
  });
  expect(() => storage.stageReadingProgressWrite!(key, raw(2))).toThrow(
    "disk full",
  );
  expect(storage.getItem(key)).toBe(raw(1));
});
