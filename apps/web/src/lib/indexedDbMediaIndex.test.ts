import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { afterEach, expect, it, vi } from "vitest";
import type { MediaEntry } from "@lumoralingo/shared/client-cache";
import { createIndexedDbMediaIndex } from "./indexedDbMediaIndex";

const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup.splice(0).forEach((close) => close());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("fences only the compound key without scanning, retaining durable resource and account fences", async () => {
  vi.stubGlobal("indexedDB", new IDBFactory());
  const index = await createIndexedDbMediaIndex();
  cleanup.push(() => index.close());
  const entry = (scope: string, id: number): MediaEntry => ({
    scope,
    key: String(id).padStart(64, "0"),
    fileId: `${String(id).padStart(32, "0")}.image`,
    mime: "image/png",
    bytes: 12,
    validatedAt: 100,
    accessedAt: 100,
    retainUntil: 1000,
  });
  const selected = entry("account-a", 1);
  const sibling = entry("account-a", 2);
  const foreign = {
    ...entry("account-b", 1),
    fileId: `${"3".repeat(32)}.image`,
  };
  for (const value of [selected, sibling, foreign])
    expect(await index.commit(value, 0, 100)).toBe("stored");

  const scans = vi.spyOn(IDBObjectStore.prototype, "getAll");
  await index.invalidate(selected.scope, selected.key);
  expect(scans).not.toHaveBeenCalled();
  expect(await index.read(selected.scope, selected.key, 100)).toEqual({
    generation: 1,
    entry: null,
  });
  expect((await index.read(sibling.scope, sibling.key, 100)).entry).toEqual(
    sibling,
  );
  expect(await index.read(foreign.scope, foreign.key, 100)).toEqual({
    generation: 0,
    entry: foreign,
  });
  expect(await index.commit(selected, 0, 100)).toBe("obsolete");
  expect(await index.commit(sibling, 0, 100)).toBe("stored");

  const absent = entry(selected.scope, 9);
  await index.invalidate(selected.scope, absent.key);
  expect(scans).toHaveBeenCalledTimes(1); // Only the sibling commit enumerated for quota.
  index.close();
  const reopened = await createIndexedDbMediaIndex();
  cleanup.push(() => reopened.close());
  expect(
    (await reopened.read(sibling.scope, sibling.key, 100)).generation,
  ).toBe(0);
  expect(await reopened.commit(selected, 0, 100)).toBe("obsolete");
  expect(await reopened.commit(absent, 0, 100)).toBe("obsolete");
  expect(await reopened.commit(sibling, 0, 100)).toBe("stored");
  expect(await reopened.commit(absent, 2, 100)).toBe("stored");

  scans.mockClear();
  await reopened.invalidate(selected.scope);
  expect(scans).toHaveBeenCalledTimes(1);
  expect(await reopened.commit(sibling, 0, 100)).toBe("obsolete");
  expect(await reopened.commit(absent, 2, 100)).toBe("obsolete");
  expect(await reopened.read(sibling.scope, sibling.key, 100)).toEqual({
    generation: 3,
    entry: null,
  });
  expect(await reopened.commit(selected, 3, 100)).toBe("stored");
  await reopened.invalidate(sibling.scope, sibling.key);
  expect(await reopened.commit(sibling, 3, 100)).toBe("obsolete");
  expect(await reopened.commit(selected, 3, 100)).toBe("stored");
  expect(await reopened.read(foreign.scope, foreign.key, 100)).toEqual({
    generation: 0,
    entry: foreign,
  });
});
