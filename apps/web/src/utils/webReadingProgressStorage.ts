import type { ReadingProgressStorage } from "@noquitlingo/shared";
import { createIndexedDbReadingLock } from "./indexedDbReadingLock";

const wrappers = new WeakMap<Storage, ReadingProgressStorage>();

type Entry = { key: string; raw: string; at: number; id: string };
function entry(key: string, raw: string | null): Entry | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw);
    const parts = key.split(":");
    if (
      !value ||
      parts.length !== 7 ||
      decodeURIComponent(parts[5]) !== value.source_type ||
      decodeURIComponent(parts[6]) !== value.source_id ||
      !["sentence", "page"].includes(value.anchor?.kind) ||
      !Number.isSafeInteger(value.anchor.index) ||
      value.anchor.index < 0
    )
      return null;
    return {
      key,
      raw,
      at: Number.isFinite(Date.parse(value.saved_at))
        ? Date.parse(value.saved_at)
        : -Infinity,
      id: typeof value.write_id === "string" ? value.write_id : "",
    };
  } catch {
    return null;
  }
}

function latestEntry(entries: Entry[]): Entry | null {
  // First discard earlier writes from each runtime, even after a wall-clock
  // adjustment. Then compare runtime heads by time/ID. A pairwise mixture of
  // counter ordering and wall-clock ordering would be non-transitive.
  const heads = new Map<string, { sequence: number; value: Entry }>();
  for (const value of entries) {
    const split = value.id.lastIndexOf(":"),
      sequence = Number(value.id.slice(split + 1));
    const counted =
      split > 0 && Number.isSafeInteger(sequence) && sequence >= 0;
    const writer = counted
      ? `counter:${value.id.slice(0, split)}`
      : `opaque:${value.key}`;
    const previous = heads.get(writer);
    if (!previous || (counted && sequence > previous.sequence))
      heads.set(writer, { sequence, value });
  }
  let latest: Entry | null = null;
  for (const { value } of heads.values())
    if (
      !latest ||
      value.at > latest.at ||
      (value.at === latest.at && value.id > latest.id)
    )
      latest = value;
  return latest;
}

/** One wrapper for every Web Reading/Study writer. The lock covers only short
 * pending-store operations, never HTTP. Origin-scoped Web Locks also coordinate
 * Electron renderer windows that share this localStorage partition. */
export function getWebReadingProgressStorage(): ReadingProgressStorage {
  const native = window.localStorage;
  const existing = wrappers.get(native);
  if (existing) return existing;
  const lockManager = () => globalThis.navigator?.locks;
  const indexedLock = createIndexedDbReadingLock();
  const canLock = () => Boolean(lockManager() || globalThis.indexedDB);
  const journalKey = (key: string, id: string) =>
    `${key}:write:${encodeURIComponent(id)}`;
  const keys = () => {
    const values: string[] = [];
    for (let index = 0; index < native.length; index++) {
      const key = native.key(index);
      if (key !== null) values.push(key);
    }
    return values;
  };
  const stages = (key: string) =>
    keys().flatMap((candidate) => {
      if (!candidate.startsWith(`${key}:write:`)) return [];
      const value = entry(key, native.getItem(candidate));
      return value?.id &&
        Number.isFinite(value.at) &&
        candidate === journalKey(key, value.id)
        ? [{ ...value, key: candidate }]
        : [];
    });
  const capture = (key: string) => {
    const base = entry(key, native.getItem(key)),
      pending = stages(key);
    // Equal write IDs prefer the base, which can contain a frozen replay basis.
    const latest = latestEntry([...(base ? [base] : []), ...pending]);
    return { base, pending, latest };
  };
  const consolidate = (key: string, snapshot: ReturnType<typeof capture>) => {
    if (!snapshot.latest) return;
    native.setItem(key, snapshot.latest.raw);
    // Delete only the immutable entries captured before publication. A peer may
    // stage another unique entry even while we hold the short consolidation lock.
    for (const candidate of snapshot.pending) native.removeItem(candidate.key);
  };
  const storage: ReadingProgressStorage = {
    getItem: (key) => {
      indexedLock.assertActive();
      return capture(key).latest?.raw ?? native.getItem(key);
    },
    setItem: (key, value) => {
      indexedLock.assertActive();
      native.setItem(key, value);
      const prepared = entry(key, value);
      if (prepared?.id) native.removeItem(journalKey(key, prepared.id));
    },
    removeItem: (key) => {
      indexedLock.assertActive();
      native.removeItem(key);
    },
    stageReadingProgressWrite: (key, raw) => {
      const value = entry(key, raw);
      if (!value?.id || !Number.isFinite(value.at))
        throw new Error("Invalid reading pending write");
      const journal = journalKey(key, value.id);
      const previous = native.getItem(journal);
      if (previous !== null && previous !== raw)
        throw new Error("Reading write identity collision");
      native.setItem(journal, raw);
    },
    commitReadingProgressWrite: (key, raw) => {
      indexedLock.assertActive();
      if (!canLock()) return; // Retain the journal if coordination is unavailable.
      const value = entry(key, raw);
      if (!value?.id || native.getItem(journalKey(key, value.id)) !== raw)
        return;
      consolidate(key, capture(key));
    },
    removeReadingProgressIfEqual: (key, raw) => {
      indexedLock.assertActive();
      const snapshot = capture(key);
      if (snapshot.latest?.raw !== raw) return false;
      if (snapshot.base) native.removeItem(key);
      for (const candidate of snapshot.pending)
        native.removeItem(candidate.key);
      return true;
    },
    readReadingProgressKeys: () => {
      return [
        ...new Set(
          keys().map((key) => {
            const split = key.lastIndexOf(":write:");
            if (split < 0) return key;
            const logical = key.slice(0, split),
              value = entry(logical, native.getItem(key));
            return value?.id &&
              Number.isFinite(value.at) &&
              key === journalKey(logical, value.id)
              ? logical
              : key;
          }),
        ),
      ];
    },
    canCompareReadingProgress: canLock,
    withReadingProgressLock: async (scope, work) => {
      const locks = lockManager();
      // IndexedDB transaction ordering provides the same short critical section
      // on HTTP/self-hosted origins. If neither primitive exists, fail closed for
      // compare/delete/replay and retain the synchronous pending journal.
      if (!locks) return globalThis.indexedDB ? indexedLock.run(work) : work();
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5_000);
      try {
        return await locks.request(
          `lumoralingo:reading-pending-lock:${scope}`,
          { mode: "exclusive", signal: controller.signal },
          work,
        );
      } finally {
        clearTimeout(timer);
      }
    },
  };
  wrappers.set(native, storage);
  return storage;
}
