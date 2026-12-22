// @vitest-environment jsdom
import { StrictMode, Suspense, startTransition, useLayoutEffect } from "react";
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { libraryEntriesApi, LibraryEntryRemoval } from "@noquitlingo/api";
import type { CacheAdmission } from "../clientCache/admission";
import type {
  CacheChange,
  ClientReadCache,
} from "../clientCache/clientReadCache";
import {
  useLibraryEntryRemoval,
  type LibraryEntryRemovalSelection,
  type LibraryEntryRemovalTarget,
} from "./useLibraryEntryRemoval";

const api = vi.hoisted(() => ({
  runtime: 0,
  remove: vi.fn<typeof libraryEntriesApi.remove>(),
}));
vi.mock("@noquitlingo/api", () => ({
  libraryEntriesApi: { remove: api.remove },
  authService: {
    captureRuntimeGuard: () => {
      const runtime = api.runtime;
      return () => api.runtime === runtime;
    },
  },
}));

type Options = Parameters<typeof useLibraryEntryRemoval>[0];
type Model = ReturnType<typeof useLibraryEntryRemoval>;
const target: LibraryEntryRemovalTarget = {
  kind: "reading",
  itemId: " book:exact / opaque-id ",
  title: "My book",
};
const removed: LibraryEntryRemoval = {
  kind: target.kind,
  item_id: target.itemId,
  status: "removed",
  removed_at: "2026-09-01T00:00:00Z",
  learning_data_retained: true,
};
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
function fakeCache(scope: string | null = "account-a") {
  let admission: CacheAdmission = Object.freeze({ scope, epoch: 1 });
  const listeners = new Set<(change: CacheChange) => void>();
  const owner = {
    getAdmission: () => admission,
    subscribe(listener: (change: CacheChange) => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    invalidate: vi.fn(),
    refresh: vi.fn(),
  };
  const emit = (change: CacheChange) => {
    for (const listener of listeners) listener(change);
  };
  return {
    cache: owner as unknown as ClientReadCache,
    owner,
    listeners,
    emit,
    setScope(next: string | null, notify = true) {
      if (admission.scope === next) return;
      admission = Object.freeze({ scope: next, epoch: admission.epoch + 1 });
      if (notify) emit({ kind: "scope", scope: next });
    },
  };
}
let cache: ReturnType<typeof fakeCache>;
let onRemoved: ReturnType<typeof vi.fn<NonNullable<Options["onRemoved"]>>>;
let onFailure: ReturnType<typeof vi.fn<NonNullable<Options["onFailure"]>>>;
const mount = (options: Partial<Options> = {}) =>
  renderHook((props: Options) => useLibraryEntryRemoval(props), {
    initialProps: { cache: cache.cache, onRemoved, onFailure, ...options },
  });
function select(hook: ReturnType<typeof mount>, item = target) {
  act(() => hook.result.current.actions.request(item));
  const selection = hook.result.current.data.selection;
  expect(selection).not.toBeNull();
  return selection!;
}
async function begin(
  hook: ReturnType<typeof mount>,
  selection: LibraryEntryRemovalSelection,
) {
  let work!: Promise<void>;
  await act(async () => {
    work = hook.result.current.actions.confirm(selection);
  });
  return { work };
}
beforeEach(() => {
  api.runtime++;
  api.remove.mockReset();
  api.remove.mockResolvedValue(removed);
  cache = fakeCache();
  onRemoved = vi.fn();
  onFailure = vi.fn();
});
afterEach(cleanup);

describe("useLibraryEntryRemoval", () => {
  it.each(["reading", "comic", "audiobook"] as const)(
    "requires confirmation and preserves the exact %s domain identity",
    async (kind) => {
      const hook = mount();
      const input = { ...target, kind };
      const selection = select(hook, input);
      expect(api.remove).not.toHaveBeenCalled();
      expect(selection.target).toEqual(input);
      expect(selection.target).not.toBe(input);
      expect(Object.isFrozen(selection)).toBe(true);
      expect(Object.isFrozen(selection.target)).toBe(true);
      input.itemId = "changed by caller";
      input.title = "changed title";
      await act(async () => hook.result.current.actions.confirm(selection));
      expect(api.remove).toHaveBeenCalledExactlyOnceWith(kind, target.itemId, {
        signal: selection.signal,
      });
      expect(onRemoved).toHaveBeenCalledExactlyOnceWith({ ...target, kind });
      expect(selection.signal.aborted).toBe(true);
      expect(hook.result.current.data).toEqual({
        selection: null,
        isRemoving: false,
        failed: false,
      });
      expect(cache.owner.invalidate).not.toHaveBeenCalled();
      expect(cache.owner.refresh).not.toHaveBeenCalled();
    },
  );

  it.each(["", " ", "\t\n"])("rejects blank identity %j", (itemId) => {
    const hook = mount();
    act(() => hook.result.current.actions.request({ ...target, itemId }));
    expect(hook.result.current.data.selection).toBeNull();
    expect(api.remove).not.toHaveBeenCalled();
  });

  it.each([null, ""])("does not prepare an empty admission (%j)", (scope) => {
    cache = fakeCache(scope);
    const hook = mount();
    act(() => hook.result.current.actions.request(target));
    expect(hook.result.current.data.selection).toBeNull();
    expect(api.remove).not.toHaveBeenCalled();
  });

  it("cancels the exact selection and rejects later confirmation", async () => {
    const hook = mount();
    const selection = select(hook);
    act(() => hook.result.current.actions.cancel(selection));
    expect(selection.signal.aborted).toBe(true);
    expect(hook.result.current.data.selection).toBeNull();
    await act(async () => hook.result.current.actions.confirm(selection));
    expect(api.remove).not.toHaveBeenCalled();
  });

  it("retains a failed selection for direct retry without exposing raw error data", async () => {
    const error = {
      detail: "private /path and https://internal.example/secret",
    };
    api.remove.mockRejectedValueOnce(error);
    const hook = mount();
    const selection = select(hook);
    await act(async () => hook.result.current.actions.confirm(selection));
    expect(hook.result.current.data).toEqual({
      selection,
      isRemoving: false,
      failed: true,
    });
    expect(JSON.stringify(hook.result.current.data)).not.toContain(
      error.detail,
    );
    expect(onFailure).toHaveBeenCalledExactlyOnceWith(error, selection);
    expect(onRemoved).not.toHaveBeenCalled();
    expect(selection.signal.aborted).toBe(false);
    const request = deferred<LibraryEntryRemoval>();
    api.remove.mockReturnValueOnce(request.promise);
    const { work } = await begin(hook, selection);
    expect(hook.result.current.data).toEqual({
      selection,
      isRemoving: true,
      failed: false,
    });
    await act(async () => {
      request.resolve(removed);
      await work;
    });
    expect(api.remove).toHaveBeenCalledTimes(2);
    expect(onRemoved).toHaveBeenCalledOnce();
    expect(hook.result.current.data.selection).toBeNull();
  });

  it("coalesces duplicate confirmation synchronously", async () => {
    const request = deferred<LibraryEntryRemoval>();
    api.remove.mockReturnValue(request.promise);
    const hook = mount();
    const selection = select(hook);
    let first!: Promise<void>;
    let duplicate!: Promise<void>;
    await act(async () => {
      first = hook.result.current.actions.confirm(selection);
      duplicate = hook.result.current.actions.confirm(selection);
      expect(duplicate).toBe(first);
    });
    expect(api.remove).toHaveBeenCalledOnce();
    expect(hook.result.current.data.isRemoving).toBe(true);
    await act(async () => {
      request.resolve(removed);
      await first;
      await duplicate;
      await hook.result.current.actions.confirm(selection);
    });
    expect(onRemoved).toHaveBeenCalledOnce();
    expect(api.remove).toHaveBeenCalledOnce();
  });

  it("rejects copied and replaced selections, including target A -> B -> A", async () => {
    const hook = mount();
    const first = select(hook);
    const second = select(hook, { ...target, itemId: "book-b" });
    const current = select(hook);
    expect(first.signal.aborted).toBe(true);
    expect(second.signal.aborted).toBe(true);
    await act(async () => {
      hook.result.current.actions.cancel(first);
      hook.result.current.actions.cancel({ ...current });
      await hook.result.current.actions.confirm(first);
      await hook.result.current.actions.confirm(second);
      await hook.result.current.actions.confirm({ ...current });
    });
    expect(hook.result.current.data.selection).toBe(current);
    expect(current.signal.aborted).toBe(false);
    expect(api.remove).not.toHaveBeenCalled();
    await act(async () => hook.result.current.actions.confirm(current));
    expect(api.remove).toHaveBeenCalledOnce();
  });

  it("does not overwrite a newer choice made by a retiring selection's abort listener", () => {
    const hook = mount();
    const selection = select(hook);
    selection.signal.addEventListener("abort", () => {
      hook.result.current.actions.request({
        ...target,
        itemId: "newest-choice",
      });
    });
    act(() => {
      hook.result.current.actions.request({ ...target, itemId: "replacement" });
    });
    expect(hook.result.current.data.selection?.target.itemId).toBe(
      "newest-choice",
    );
    expect(api.remove).not.toHaveBeenCalled();
  });

  it("refuses replacement and ordinary cancellation while a mutation is pending", async () => {
    const request = deferred<LibraryEntryRemoval>();
    api.remove.mockReturnValue(request.promise);
    const hook = mount();
    const selection = select(hook);
    let work!: Promise<void>;
    await act(async () => {
      work = hook.result.current.actions.confirm(selection);
      hook.result.current.actions.cancel(selection);
      hook.result.current.actions.request({ ...target, itemId: "book-b" });
    });
    expect(hook.result.current.data.selection).toBe(selection);
    expect(selection.signal.aborted).toBe(false);
    expect(api.remove).toHaveBeenCalledOnce();
    await act(async () => {
      request.resolve(removed);
      await work;
    });
    expect(onRemoved).toHaveBeenCalledExactlyOnceWith(target);
  });

  it.each(["success", "failure"])(
    "aborts on unmount and suppresses late %s",
    async (outcome) => {
      const request = deferred<LibraryEntryRemoval>();
      api.remove.mockReturnValue(request.promise);
      const hook = mount();
      const selection = select(hook);
      const actions = hook.result.current.actions;
      const { work } = await begin(hook, selection);
      hook.unmount();
      expect(selection.signal.aborted).toBe(true);
      expect(cache.listeners.size).toBe(0);
      await act(async () => {
        actions.request(target);
        await actions.confirm(selection);
        if (outcome === "success") request.resolve(removed);
        else request.reject(new Error("late private error"));
        await work;
      });
      expect(api.remove).toHaveBeenCalledOnce();
      expect(onRemoved).not.toHaveBeenCalled();
      expect(onFailure).not.toHaveBeenCalled();
    },
  );

  it("retires a prepared selection on unmount", async () => {
    const hook = mount();
    const selection = select(hook);
    const actions = hook.result.current.actions;
    hook.unmount();
    expect(selection.signal.aborted).toBe(true);
    await actions.confirm(selection);
    expect(api.remove).not.toHaveBeenCalled();
  });

  it.each([null, "account-b"])(
    "promptly aborts admission retirement to %j before React flushes",
    (scope) => {
      const hook = mount();
      const selection = select(hook);
      act(() => {
        cache.setScope(scope);
        expect(selection.signal.aborted).toBe(true);
      });
      expect(hook.result.current.data.selection).toBeNull();
      expect(onFailure).not.toHaveBeenCalled();
    },
  );

  it.each([true, false])(
    "rejects account A -> B -> A before confirm (notifications=%s)",
    async (notify) => {
      const hook = mount();
      const selection = select(hook);
      const actions = hook.result.current.actions;
      await act(async () => {
        cache.setScope("account-b", notify);
        cache.setScope("account-a", notify);
        await actions.confirm(selection);
      });
      expect(selection.signal.aborted).toBe(true);
      expect(api.remove).not.toHaveBeenCalled();
      expect(hook.result.current.data.selection).toBeNull();
    },
  );

  it.each([true, false])(
    "fences A -> B -> A while awaiting transport (notifications=%s)",
    async (notify) => {
      const request = deferred<LibraryEntryRemoval>();
      api.remove.mockReturnValue(request.promise);
      const hook = mount();
      const selection = select(hook);
      const { work } = await begin(hook, selection);
      await act(async () => {
        cache.setScope("account-b", notify);
        cache.setScope("account-a", notify);
        if (notify) expect(selection.signal.aborted).toBe(true);
        request.resolve(removed);
        await work;
      });
      expect(selection.signal.aborted).toBe(true);
      expect(hook.result.current.data.selection).toBeNull();
      expect(onRemoved).not.toHaveBeenCalled();
      expect(onFailure).not.toHaveBeenCalled();
    },
  );

  it.each(["success", "failure"])(
    "never clears a newer selection with an old account's late %s",
    async (outcome) => {
      const oldRequest = deferred<LibraryEntryRemoval>();
      const newRequest = deferred<LibraryEntryRemoval>();
      api.remove.mockReturnValueOnce(oldRequest.promise);
      api.remove.mockReturnValueOnce(newRequest.promise);
      const hook = mount();
      const old = select(hook);
      const oldActions = hook.result.current.actions;
      const { work: oldWork } = await begin(hook, old);
      act(() => {
        api.runtime += 2;
        cache.setScope("account-b");
        cache.setScope("account-a");
      });
      const current = select(hook, { ...target, itemId: "book-b" });
      const { work: newWork } = await begin(hook, current);
      await act(async () => {
        oldActions.request(target);
        oldActions.cancel(current);
        await oldActions.confirm(current);
        if (outcome === "success") oldRequest.resolve(removed);
        else oldRequest.reject(new Error("obsolete error"));
        await oldWork;
      });
      expect(hook.result.current.data).toEqual({
        selection: current,
        isRemoving: true,
        failed: false,
      });
      expect(current.signal.aborted).toBe(false);
      expect(onRemoved).not.toHaveBeenCalled();
      expect(onFailure).not.toHaveBeenCalled();
      await act(async () => {
        newRequest.resolve(removed);
        await newWork;
      });
      expect(onRemoved).toHaveBeenCalledExactlyOnceWith(current.target);
    },
  );

  it("cannot prepare an old visible card during the auth/cache handoff", async () => {
    const hook = mount();
    const oldActions = hook.result.current.actions;
    const admission = cache.cache.getAdmission();
    api.runtime++;
    act(() => oldActions.request(target));
    const staleSelection = hook.result.current.data.selection;
    if (staleSelection) {
      await act(async () => oldActions.confirm(staleSelection));
    }
    expect(cache.cache.getAdmission()).toBe(admission);
    expect(hook.result.current.data.selection).toBeNull();
    expect(api.remove).not.toHaveBeenCalled();

    act(() => cache.setScope("account-b"));
    const selection = select(hook);
    await act(async () => hook.result.current.actions.confirm(selection));
    expect(api.remove).toHaveBeenCalledOnce();
    expect(onRemoved).toHaveBeenCalledExactlyOnceWith(target);
  });

  it("checks runtime retirement before confirming even with unchanged admission", async () => {
    const hook = mount();
    const selection = select(hook);
    api.runtime += 2;
    await act(async () => hook.result.current.actions.confirm(selection));
    expect(selection.signal.aborted).toBe(true);
    expect(api.remove).not.toHaveBeenCalled();
    expect(hook.result.current.data.selection).toBeNull();
  });

  it("checks identity again between confirmation and transport", async () => {
    const hook = mount();
    const selection = select(hook);
    await act(async () => {
      const work = hook.result.current.actions.confirm(selection);
      api.runtime += 2;
      await work;
    });
    expect(api.remove).not.toHaveBeenCalled();
    expect(selection.signal.aborted).toBe(true);
  });

  it.each(["success", "failure"])(
    "rejects runtime-only A -> B -> A after a transport %s",
    async (outcome) => {
      const request = deferred<LibraryEntryRemoval>();
      api.remove.mockReturnValue(request.promise);
      const hook = mount();
      const selection = select(hook);
      const { work } = await begin(hook, selection);
      await act(async () => {
        api.runtime += 2;
        if (outcome === "success") request.resolve(removed);
        else request.reject("private failure");
        await work;
      });
      expect(selection.signal.aborted).toBe(true);
      expect(hook.result.current.data.selection).toBeNull();
      expect(onRemoved).not.toHaveBeenCalled();
      expect(onFailure).not.toHaveBeenCalled();
    },
  );

  it("aborts a runtime-retired selection on the next committed render", () => {
    const hook = mount();
    const selection = select(hook);
    api.runtime++;
    hook.rerender({ cache: cache.cache, onRemoved, onFailure });
    expect(selection.signal.aborted).toBe(true);
    expect(hook.result.current.data.selection).toBeNull();
  });

  it.each([undefined, "refresh"] as const)(
    "does not confuse successful API invalidation (%s) with admission retirement",
    async (mode) => {
      const request = deferred<LibraryEntryRemoval>();
      api.remove.mockImplementationOnce(() => {
        cache.emit({
          kind: "invalidate",
          scope: "account-a",
          domains: ["navigation", "reading-core"],
          ...(mode ? { mode } : {}),
        });
        return request.promise;
      });
      const admission = cache.cache.getAdmission();
      const hook = mount();
      const selection = select(hook);
      const { work } = await begin(hook, selection);
      expect(cache.cache.getAdmission()).toBe(admission);
      expect(selection.signal.aborted).toBe(false);
      expect(hook.result.current.data.isRemoving).toBe(true);
      await act(async () => {
        request.resolve(removed);
        await work;
      });
      expect(onRemoved).toHaveBeenCalledExactlyOnceWith(target);
      expect(hook.result.current.data.selection).toBeNull();
    },
  );

  it("retires successful ownership before feedback and rechecks abort-listener handoff", async () => {
    const hook = mount();
    const selection = select(hook);
    const aborted = vi.fn(() => {
      expect(api.remove).toHaveBeenCalledOnce();
      api.runtime++;
    });
    selection.signal.addEventListener("abort", aborted);
    await act(async () => hook.result.current.actions.confirm(selection));
    expect(aborted).toHaveBeenCalledOnce();
    expect(selection.signal.aborted).toBe(true);
    expect(hook.result.current.data.selection).toBeNull();
    expect(onRemoved).not.toHaveBeenCalled();
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("does not recast a success callback exception as mutation failure", async () => {
    onRemoved.mockImplementation(() => {
      throw new Error("feedback failed");
    });
    const hook = mount();
    const selection = select(hook);
    await act(async () => hook.result.current.actions.confirm(selection));
    expect(hook.result.current.data).toEqual({
      selection: null,
      isRemoving: false,
      failed: false,
    });
    expect(onRemoved).toHaveBeenCalledOnce();
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("keeps diagnostic callback exceptions out of the retry flow", async () => {
    api.remove.mockRejectedValueOnce(new Error("private transport detail"));
    onFailure.mockImplementation(() => {
      throw new Error("diagnostics failed");
    });
    const hook = mount();
    const selection = select(hook);
    await act(async () => hook.result.current.actions.confirm(selection));
    expect(hook.result.current.data.failed).toBe(true);
    expect(hook.result.current.data.selection).toBe(selection);
    await act(async () => hook.result.current.actions.confirm(selection));
    expect(onRemoved).toHaveBeenCalledOnce();
  });

  it("does not clear a new selection opened by the success callback", async () => {
    const hook = mount();
    onRemoved.mockImplementation(() => {
      hook.result.current.actions.request({ ...target, itemId: "book-b" });
    });
    const selection = select(hook);
    await act(async () => hook.result.current.actions.confirm(selection));
    expect(hook.result.current.data.selection?.target.itemId).toBe("book-b");
    expect(hook.result.current.data.isRemoving).toBe(false);
  });

  it("handles StrictMode effect replay without duplicate mutation or leaked listeners", async () => {
    const hook = renderHook(
      () =>
        useLibraryEntryRemoval({ cache: cache.cache, onRemoved, onFailure }),
      { wrapper: StrictMode },
    );
    const selection = select(hook);
    await act(async () => hook.result.current.actions.confirm(selection));
    expect(api.remove).toHaveBeenCalledOnce();
    expect(onRemoved).toHaveBeenCalledOnce();
    hook.unmount();
    expect(cache.listeners.size).toBe(0);
  });

  it.each([false, true])(
    "keeps suspended props out of committed callbacks (different cache=%s)",
    async (differentCache) => {
      let committed!: Model;
      let suspended!: Model;
      const suspension = deferred<never>();
      const alternate = fakeCache("account-b");
      const uncommittedRemoved = vi.fn();
      const uncommittedFailure = vi.fn();
      function Harness(props: Options & { suspend?: boolean }) {
        const model = useLibraryEntryRemoval(props);
        useLayoutEffect(() => {
          committed = model;
        });
        if (props.suspend) {
          suspended = model;
          throw suspension.promise;
        }
        return <span>{model.data.selection?.target.title ?? "idle"}</span>;
      }
      const ui = (options: Options & { suspend?: boolean }) => (
        <Suspense fallback={<span>waiting</span>}>
          <Harness {...options} />
        </Suspense>
      );
      const view = render(ui({ cache: cache.cache, onRemoved, onFailure }));
      act(() => committed.actions.request(target));
      const selection = committed.data.selection!;
      await act(async () => {
        startTransition(() => {
          view.rerender(
            ui({
              cache: differentCache ? alternate.cache : cache.cache,
              onRemoved: uncommittedRemoved,
              onFailure: uncommittedFailure,
              suspend: true,
            }),
          );
        });
      });
      if (differentCache) {
        await act(async () => {
          suspended.actions.request({ ...target, itemId: "uncommitted" });
          suspended.actions.cancel(selection);
          await suspended.actions.confirm(selection);
        });
        expect(api.remove).not.toHaveBeenCalled();
      }
      expect(selection.signal.aborted).toBe(false);
      expect(committed.data.selection).toBe(selection);
      await act(async () => committed.actions.confirm(selection));
      expect(onRemoved).toHaveBeenCalledExactlyOnceWith(target);
      expect(uncommittedRemoved).not.toHaveBeenCalled();
      expect(uncommittedFailure).not.toHaveBeenCalled();
      expect(onFailure).not.toHaveBeenCalled();
    },
  );
});
