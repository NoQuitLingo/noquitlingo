import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createCacheScope } from "../clientCache/identity";
import { CacheReadError } from "../clientCache/errors";
import type { ReadingProgressConflict } from "../utils/readingProgressPreparation";
import { useReadingProgressDecision } from "./useReadingProgressDecision";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const scope = createCacheScope("https://reader.test", "a");
const cache = new ClientReadCache(createMemoryCacheStorage());
let tree: ReactTestRenderer;
let result: ReturnType<typeof useReadingProgressDecision>;
const invalidate = vi.spyOn(cache, "invalidateScope");
function deferred() {
  let resolve!: () => void, reject!: (reason: unknown) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  return { promise, resolve, reject };
}
function decision(
  choose: ReadingProgressConflict["choose"] = vi.fn(async () => {}),
  isCurrent = () => true,
) {
  return { choose, isCurrent, scope } as unknown as ReadingProgressConflict;
}
function Harness({
  conflict,
  onResolved,
}: {
  conflict: ReadingProgressConflict;
  onResolved: () => void | Promise<unknown>;
}) {
  result = useReadingProgressDecision(conflict, cache, onResolved);
  return null;
}
async function mount(conflict: ReadingProgressConflict, onResolved = vi.fn()) {
  await act(async () => {
    tree = create(<Harness conflict={conflict} onResolved={onResolved} />);
  });
  return onResolved;
}
afterEach(async () => {
  await act(async () => tree?.unmount());
  invalidate.mockClear();
});

it("serializes immediate double taps and remains busy until fresh state is requested", async () => {
  const held = deferred(),
    refreshed = deferred();
  const choose = vi.fn(() => held.promise);
  const onResolved = await mount(
    decision(choose),
    vi.fn(() => refreshed.promise),
  );
  let pending!: Promise<void>;
  await act(async () => {
    pending = result.actions.choose(0);
    await result.actions.choose("remote");
  });
  expect(choose).toHaveBeenCalledTimes(1);
  expect(result.data).toEqual({ busy: true, failed: false });
  await act(async () => {
    held.resolve();
  });
  expect(onResolved).toHaveBeenCalledTimes(1);
  expect(result.data.busy).toBe(true);
  await act(async () => {
    refreshed.resolve();
    await pending;
  });
  expect(result.data).toEqual({ busy: false, failed: false });
});
it.each(["unmount", "new-conflict", "retired-account"] as const)(
  "ignores a late denial after %s",
  async (mode) => {
    const held = deferred();
    let current = true;
    const choose = vi.fn(
      (_choice: "remote" | number, _signal: AbortSignal) => held.promise,
    );
    const onResolved = await mount(decision(choose, () => current));
    let pending!: Promise<void>;
    await act(async () => {
      pending = result.actions.choose("remote");
    });
    await act(async () => {
      if (mode === "unmount") tree.unmount();
      else if (mode === "new-conflict")
        tree.update(<Harness conflict={decision()} onResolved={onResolved} />);
      else current = false;
    });
    if (mode !== "retired-account")
      expect(choose.mock.calls[0][1].aborted).toBe(true);
    await act(async () => {
      held.reject(new CacheReadError("forbidden"));
      await pending;
    });
    expect(onResolved).not.toHaveBeenCalled();
    expect(invalidate).not.toHaveBeenCalled();
    if (mode === "new-conflict")
      expect(result.data).toEqual({ busy: false, failed: false });
  },
);
it("keeps failed decisions visible and invalidates only the captured denied scope", async () => {
  cache.setScope(scope);
  const onResolved = await mount(
    decision(vi.fn().mockRejectedValue(new CacheReadError("forbidden"))),
  );
  await act(async () => {
    await result.actions.choose(0);
  });
  expect(result.data).toEqual({ busy: false, failed: true });
  expect(invalidate).toHaveBeenCalledExactlyOnceWith(
    scope,
    ["reading-core"],
    "forbidden",
  );
  expect(onResolved).not.toHaveBeenCalled();
});
it("a transient choice failure does not discard content or automatically retry", async () => {
  const choose = vi.fn().mockRejectedValue(new CacheReadError("unavailable"));
  const onResolved = await mount(decision(choose));
  await act(async () => {
    await result.actions.choose("remote");
  });
  expect(result.data).toEqual({ busy: false, failed: true });
  expect(choose).toHaveBeenCalledTimes(1);
  expect(invalidate).not.toHaveBeenCalled();
  expect(onResolved).not.toHaveBeenCalled();
});
