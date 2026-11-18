import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "./clientReadCache";
import { createMemoryCacheStorage } from "./memoryStorage";
import { createReadingNavigationIntent } from "./index";

const previousSourceId = "epub:book@u8:0";
const targetSourceId = "epub:book@u8:1";
const previousRevision = "a".repeat(64);
let cache: ClientReadCache;
const options = () => ({
  cache,
  previousSourceId,
  previousRevision,
  nextSourceId: targetSourceId,
  targetSourceId,
  isCurrent: () => true,
});
beforeEach(() => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope("account-a");
});
afterEach(() => cache.dispose());

describe("foreground Reading navigation intent", () => {
  it("captures only explicit next-chapter evidence and can be consumed once", () => {
    const read = vi.spyOn(cache, "read");
    const intent = createReadingNavigationIntent(options())!;
    const signal = new AbortController().signal;
    expect(intent.take(targetSourceId, signal)).toEqual({
      previousSourceId,
      previousRevision,
    });
    expect(intent.take(targetSourceId, signal)).toBeUndefined();
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    { previousSourceId: undefined },
    { previousSourceId: null },
    { previousSourceId: targetSourceId },
    { previousSourceId: "plain_text:book:0" },
    { previousSourceId: "epub:book" },
    { previousSourceId: "epub:book:0\n" },
    { targetSourceId: undefined },
    { targetSourceId: null },
    { targetSourceId: "plain_text:book:1", nextSourceId: "plain_text:book:1" },
    { targetSourceId: "epub:book", nextSourceId: "epub:book" },
    { targetSourceId: "epub:book:1\n", nextSourceId: "epub:book:1\n" },
    { nextSourceId: undefined },
    { nextSourceId: null },
    { nextSourceId: "epub:book@u8:2" },
    { previousRevision: undefined },
    { previousRevision: null },
    { previousRevision: "" },
    { previousRevision: "a".repeat(63) },
    { previousRevision: "a".repeat(65) },
    { previousRevision: "A".repeat(64) },
    { previousRevision: "g".repeat(64) },
    { previousRevision: "a".repeat(64) + "\n" },
    { isCurrent: () => false },
  ])("rejects ineligible navigation evidence %j", (invalid) => {
    expect(
      createReadingNavigationIntent({ ...options(), ...invalid }),
    ).toBeUndefined();
  });

  it.each([null, "", "   "])(
    "requires an admitted nonempty scope (%j)",
    (scope) => {
      cache.setScope(scope);
      expect(createReadingNavigationIntent(options())).toBeUndefined();
    },
  );

  it.each(["target", "signal", "foreground", "retire"])(
    "retires permanently even when the first take is invalidated by %s",
    (reason) => {
      let current = true;
      const intent = createReadingNavigationIntent({
        ...options(),
        isCurrent: () => current,
      })!;
      const controller = new AbortController();
      if (reason === "signal") controller.abort();
      if (reason === "foreground") current = false;
      if (reason === "retire") intent.retire();
      expect(
        intent.take(
          reason === "target" ? previousSourceId : targetSourceId,
          controller.signal,
        ),
      ).toBeUndefined();
      current = true;
      expect(
        intent.take(targetSourceId, new AbortController().signal),
      ).toBeUndefined();
    },
  );

  it("rejects an A-B-A admission round trip despite the same final scope", () => {
    const intent = createReadingNavigationIntent(options())!;
    cache.setScope("account-b");
    cache.setScope("account-a");
    expect(
      intent.take(targetSourceId, new AbortController().signal),
    ).toBeUndefined();
  });

  it("does not mistake an unchanged admission for a new runtime", () => {
    const intent = createReadingNavigationIntent(options())!;
    cache.setScope("account-a");
    expect(intent.take(targetSourceId, new AbortController().signal)).toEqual({
      previousSourceId,
      previousRevision,
    });
  });
});
