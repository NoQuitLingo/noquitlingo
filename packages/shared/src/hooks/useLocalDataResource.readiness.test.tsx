// @vitest-environment jsdom
import { useMemo } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { CacheReadError } from "../clientCache/errors";
import { CacheStorageNotStartedError } from "../clientCache/storageDeadline";
import { createCacheScope } from "../clientCache/identity";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { LocalDataError, type LocalResource } from "../localData/contracts";
import { projectedRecord } from "../localData/records";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
import { useLocalDataResource } from "./useLocalDataResource";
import { useLocalResourceModel } from "./useLocalSnapshotModel";

const disposers: Array<() => void> = [];
afterEach(() => {
  cleanup();
  for (const dispose of disposers.splice(0).reverse()) dispose();
  vi.restoreAllMocks();
});
function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
async function fixture() {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://readiness.test", "alice"));
  const local = await createHookLocalDataFixture(cache);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  disposers.push(() => {
    client.clear();
    local.dispose();
    cache.dispose();
  });
  let readGate: Promise<void> | undefined;
  let complete = true;
  const resource: LocalResource<string[] | null> = {
    feature: "navigation",
    id: "navigation:readiness",
    collections: ["resource-snapshots"],
    async read(context) {
      await readGate;
      const page = await context.query({
        collection: "resource-snapshots",
        ids: ["readiness"],
        limit: 1,
      });
      return {
        data: page.records[0]?.value as string[] | null | undefined,
        complete: !!page.records.length && complete,
      };
    },
    synchronize: vi.fn(async () => {}),
  };
  const save = async (value: string[] | null) =>
    (await local.runtime.context()).commit({
      origin: "remote",
      upserts: [projectedRecord("resource-snapshots", "readiness", value)],
    });
  const mount = () =>
    renderHook(() =>
      useLocalDataResource({
        runtime: local.runtime,
        resource,
        queryClient: client,
      }),
    );
  return {
    cache,
    runtime: local.runtime,
    client,
    resource,
    save,
    mount,
    holdRead(gate: Promise<void>) {
      readGate = gate;
    },
    setPartial() {
      complete = false;
    },
  };
}

it("keeps a successful missing envelope loading through sync and the commit-to-reread publication gap", async () => {
  const owner = await fixture();
  const acquisition = deferred();
  const publication = deferred();
  owner.resource.synchronize = vi.fn(async () => {
    await acquisition.promise;
    await owner.save(["Continue book"]);
  });
  const view = owner.mount();
  try {
    await waitFor(() => {
      expect(owner.client.isFetching()).toBe(0);
      expect(owner.runtime.refreshState(owner.resource.id)).toBe("running");
    });
    expect(view.result.current.data).toBeUndefined();
    expect(view.result.current.isLoading).toBe(true);
    expect(view.result.current.failure).toBeNull();
    owner.holdRead(publication.promise);
    act(() => acquisition.resolve());
    await waitFor(() => {
      expect(view.result.current.refreshStatus).toBe("idle");
      expect(owner.client.isFetching()).toBe(1);
    });
    expect(view.result.current.data).toBeUndefined();
    expect(view.result.current.isLoading).toBe(true);
    expect(view.result.current.failure).toBeNull();
    act(() => publication.resolve());
    await waitFor(() =>
      expect(view.result.current.data).toEqual(["Continue book"]),
    );
    expect(view.result.current.isLoading).toBe(false);
    expect(view.result.current.failure).toBeNull();
  } finally {
    acquisition.resolve();
    publication.resolve();
  }
});

it.each([true, false])(
  "waits for initial local restoration before reporting a failed refresh (saved=%s)",
  async (saved) => {
    const owner = await fixture();
    if (saved) await owner.save(["Retained book"]);
    const publication = deferred();
    owner.holdRead(publication.promise);
    owner.resource.synchronize = vi.fn(async () => {
      throw new TypeError("offline");
    });
    const view = renderHook(() =>
      useLocalResourceModel(owner.cache, owner.resource, true, owner.client),
    );
    try {
      await waitFor(() =>
        expect(owner.runtime.refreshState(owner.resource.id)).toBe("failed"),
      );
      expect(view.result.current.data.isLoading).toBe(true);
      expect(view.result.current.data.error).toBeNull();
      act(() => publication.resolve());
      await waitFor(() => {
        expect(view.result.current.data.isLoading).toBe(false);
        expect(view.result.current.data.error).toMatchObject({
          code: "unavailable",
        });
      });
      expect(view.result.current.data.value).toEqual(
        saved ? ["Retained book"] : undefined,
      );
    } finally {
      publication.resolve();
    }
  },
);

it.each([{ value: [] }, { value: null }, { value: ["Retained book"] }])(
  "does not block an admitted value $value during remote work or local rereads",
  async ({ value }) => {
    const owner = await fixture();
    owner.setPartial();
    await owner.save(value === null ? null : [...value]);
    const acquisition = deferred();
    const publication = deferred();
    owner.resource.synchronize = vi.fn(async () => acquisition.promise);
    const view = owner.mount();
    try {
      await waitFor(() => expect(view.result.current.data).toEqual(value));
      expect(view.result.current.coverage).toBe("partial");
      expect(view.result.current.isLoading).toBe(false);
      owner.holdRead(publication.promise);
      act(() => owner.runtime.changed(["resource-snapshots"]));
      await waitFor(() => expect(owner.client.isFetching()).toBe(1));
      expect(view.result.current.isLoading).toBe(false);
      expect(view.result.current.data).toEqual(value);
    } finally {
      acquisition.resolve();
      publication.resolve();
    }
  },
);

it.each(["deferred", "failed", "idle"] as const)(
  "settles a cold %s miss into safe recovery, not false empty or perpetual loading",
  async (status) => {
    const owner = await fixture();
    if (status === "deferred") owner.runtime.setAvailable(false);
    if (status === "failed")
      owner.resource.synchronize = vi.fn(async () => {
        throw new Error("/private/provider?secret=hidden");
      });
    const view = owner.mount();
    await waitFor(() => {
      expect(view.result.current.refreshStatus).toBe(status);
      expect(view.result.current.isLoading).toBe(false);
      expect(view.result.current.failure).toBeInstanceOf(CacheReadError);
    });
    expect(view.result.current.availability).toBe("missing");
    expect(view.result.current.data).toBeUndefined();
    expect(view.result.current.failure).toMatchObject({ code: "unavailable" });
    expect(view.result.current.failure?.message).not.toContain("private");
    let outcome!: Awaited<ReturnType<typeof view.result.current.refresh>>;
    await act(async () => {
      outcome = await view.result.current.refresh();
    });
    expect(outcome).toMatchObject({
      isError: true,
      isSuccess: false,
      error: { code: "unavailable" },
    });
    owner.resource.synchronize = vi.fn(async () => {
      await owner.save([]);
    });
    owner.runtime.setAvailable(true);
    await act(async () => {
      outcome = await view.result.current.refresh();
    });
    await waitFor(() => expect(view.result.current.data).toEqual([]));
    expect(outcome.isSuccess).toBe(true);
    expect(view.result.current.failure).toBeNull();
    expect(view.result.current.isLoading).toBe(false);
  },
);

it("retains usable data and reports a failed explicit refresh separately", async () => {
  const owner = await fixture();
  await owner.save(["Retained book"]);
  owner.resource.synchronize = vi.fn(async () => {
    throw new TypeError("offline");
  });
  const view = owner.mount();
  await waitFor(() =>
    expect(view.result.current.data).toEqual(["Retained book"]),
  );
  let outcome!: Awaited<ReturnType<typeof view.result.current.refresh>>;
  await act(async () => {
    outcome = await view.result.current.refresh();
  });
  expect(outcome).toMatchObject({
    isError: true,
    isSuccess: false,
    error: { code: "unavailable" },
  });
  expect(view.result.current.isLoading).toBe(false);
  expect(view.result.current.data).toEqual(["Retained book"]);
});

it("does not give a disabled observer loading or a synthetic miss while another observer synchronizes its resource", async () => {
  const owner = await fixture();
  const acquisition = deferred();
  owner.resource.synchronize = vi.fn(async () => {
    await acquisition.promise;
    await owner.save([]);
  });
  const view = renderHook(() => ({
    active: useLocalResourceModel(
      owner.cache,
      owner.resource,
      true,
      owner.client,
    ),
    disabled: useLocalResourceModel(
      owner.cache,
      owner.resource,
      false,
      owner.client,
    ),
  }));
  try {
    await waitFor(() =>
      expect(view.result.current.active.data.isRefreshing).toBe(true),
    );
    expect(view.result.current.active.data.isLoading).toBe(true);
    expect(view.result.current.disabled.data.isLoading).toBe(false);
    expect(view.result.current.disabled.data.error).toBeNull();
    expect(view.result.current.disabled.data.value).toBeUndefined();
  } finally {
    acquisition.resolve();
  }
});

it("preserves an authoritative restriction instead of synthesizing missing-data loading or recovery", async () => {
  const owner = await fixture();
  owner.resource.read = vi.fn(async () => {
    throw new LocalDataError("restricted");
  });
  const view = owner.mount();
  await waitFor(() =>
    expect(view.result.current.failure).toMatchObject({ code: "restricted" }),
  );
  expect(view.result.current.availability).toBe("restricted");
  expect(view.result.current.isLoading).toBe(false);
  expect(view.result.current.data).toBeUndefined();
  expect(owner.resource.read).toHaveBeenCalledTimes(1);
});

it("keeps a saved-data read pending when the native queue rejects its first admission", async () => {
  const owner = await fixture();
  await owner.save(["Retained book"]);
  owner.runtime.setAvailable(false);
  const read = owner.resource.read;
  const retry = deferred();
  owner.resource.read = vi
    .fn(read)
    .mockRejectedValueOnce(new CacheStorageNotStartedError())
    .mockImplementationOnce(async (context) => {
      await retry.promise;
      return read(context);
    });
  const failures: unknown[] = [];
  const view = renderHook(() => {
    const result = useLocalDataResource({
      runtime: owner.runtime,
      resource: owner.resource,
      queryClient: owner.client,
    });
    failures.push(result.failure);
    return result;
  });
  try {
    await waitFor(() => expect(owner.resource.read).toHaveBeenCalledTimes(2));
    expect(view.result.current.isLoading).toBe(true);
    expect(view.result.current.data).toBeUndefined();
    expect(failures.every((failure) => failure === null)).toBe(true);
    act(() => retry.resolve());
    await waitFor(() =>
      expect(view.result.current.data).toEqual(["Retained book"]),
    );
    expect(view.result.current.isLoading).toBe(false);
    expect(failures.every((failure) => failure === null)).toBe(true);
  } finally {
    retry.resolve();
  }
});

it.each([
  {
    kind: "queue admission",
    error: new CacheStorageNotStartedError(),
    attempts: 3,
  },
  { kind: "actual storage", error: new Error("storage failed"), attempts: 1 },
])(
  "reports a terminal $kind failure after only its allowed attempts",
  async ({ error, attempts }) => {
    const owner = await fixture();
    owner.runtime.setAvailable(false);
    owner.resource.read = vi.fn().mockRejectedValue(error);
    const view = owner.mount();
    await waitFor(() => expect(view.result.current.failure).toBe(error));
    expect(view.result.current.isLoading).toBe(false);
    expect(owner.resource.read).toHaveBeenCalledTimes(attempts);
  },
);

it("does not run an old account's scheduled read retry against the next account", async () => {
  const owner = await fixture();
  owner.runtime.setAvailable(false);
  const contexts: string[] = [];
  const first = deferred();
  const oldScope = owner.cache.getScope();
  owner.resource.read = vi.fn(async (context) => {
    contexts.push(context.scope);
    if (context.scope === oldScope) {
      first.resolve();
      throw new CacheStorageNotStartedError();
    }
    return { data: ["Current account"], complete: true };
  });
  const view = owner.mount();
  await act(async () => first.promise);
  const retiredQuery = owner.client.getQueryCache().getAll()[0];
  act(() =>
    owner.cache.setScope(createCacheScope("https://readiness.test", "bob")),
  );
  await waitFor(() =>
    expect(view.result.current.data).toEqual(["Current account"]),
  );
  await waitFor(() => expect(retiredQuery.state.fetchStatus).toBe("idle"));
  expect(contexts).toEqual([oldScope, owner.cache.getScope()]);
  expect(view.result.current.failure).toBeNull();
});

it("fences missing-value readiness and late publication across A to B to A", async () => {
  const owner = await fixture();
  const old = deferred();
  const current = deferred();
  let calls = 0;
  owner.resource.synchronize = vi.fn(async (context) => {
    calls += 1;
    const first = calls === 1;
    await (first ? old.promise : current.promise);
    await context.commit({
      origin: "remote",
      upserts: [
        projectedRecord("resource-snapshots", "readiness", [
          first ? "Old" : "Current",
        ]),
      ],
    });
  });
  const view = owner.mount();
  try {
    await waitFor(() => expect(calls).toBe(1));
    await act(async () => {
      owner.cache.setScope(createCacheScope("https://readiness.test", "bob"));
      owner.cache.setScope(createCacheScope("https://readiness.test", "alice"));
      await owner.runtime.context();
    });
    await waitFor(() => expect(calls).toBe(2));
    act(() => old.resolve());
    await waitFor(() => expect(owner.client.isFetching()).toBe(0));
    expect(view.result.current.data).toBeUndefined();
    expect(view.result.current.isLoading).toBe(true);
    expect(view.result.current.failure).toBeNull();
    act(() => current.resolve());
    await waitFor(() => expect(view.result.current.data).toEqual(["Current"]));
  } finally {
    old.resolve();
    current.resolve();
  }
});

function observeWindow(owner: Awaited<ReturnType<typeof fixture>>) {
  return renderHook(
    ({ limit, selection, retain }) => {
      const resource = useMemo(
        () => ({
          ...owner.resource,
          queryKey: `${selection}:${limit}`,
          async read(context: Parameters<typeof owner.resource.read>[0]) {
            const value = await owner.resource.read(context);
            return { ...value, data: value.data?.slice(0, limit) };
          },
        }),
        [limit, selection],
      );
      return useLocalDataResource({
        runtime: owner.runtime,
        resource,
        queryClient: owner.client,
        synchronize: false,
        continuityKey: retain ? selection : undefined,
      });
    },
    { initialProps: { limit: 2, selection: "books", retain: true } },
  );
}

it("keeps admitted rows during a larger local-window read without acquiring more data", async () => {
  const owner = await fixture();
  await owner.save(["One", "Two", "Three", "Four"]);
  const view = observeWindow(owner);
  await waitFor(() => expect(view.result.current.data).toEqual(["One", "Two"]));
  const gate = deferred();
  owner.holdRead(gate.promise);
  try {
    view.rerender({ limit: 4, selection: "books", retain: true });
    await waitFor(() =>
      expect(view.result.current.isPlaceholderData).toBe(true),
    );
    expect(view.result.current.data).toEqual(["One", "Two"]);
    expect(view.result.current.isLoading).toBe(false);
    expect(owner.resource.synchronize).not.toHaveBeenCalled();
    act(() => gate.resolve());
    await waitFor(() =>
      expect(view.result.current.data).toEqual(["One", "Two", "Three", "Four"]),
    );
    expect(view.result.current.isPlaceholderData).toBe(false);
  } finally {
    gate.resolve();
  }
});

it.each([
  "selection",
  "account",
  "epoch",
  "disabled-continuity",
  "restricted",
] as const)(
  "does not retain a window across %s boundaries",
  async (boundary) => {
    const owner = await fixture();
    await owner.save(["One", "Two", "Three", "Four"]);
    const view = observeWindow(owner);
    await waitFor(() =>
      expect(view.result.current.data).toEqual(["One", "Two"]),
    );
    const gate = deferred();
    owner.holdRead(gate.promise);
    try {
      if (boundary === "restricted") {
        owner.resource.read = async () => {
          await gate.promise;
          throw new LocalDataError("restricted");
        };
      }
      view.rerender({
        limit: 4,
        selection: boundary === "selection" ? "comics" : "books",
        retain: boundary !== "disabled-continuity",
      });
      if (boundary === "account" || boundary === "epoch") {
        act(() => {
          owner.cache.setScope(
            createCacheScope("https://readiness.test", "bob"),
          );
          if (boundary === "epoch")
            owner.cache.setScope(
              createCacheScope("https://readiness.test", "alice"),
            );
        });
      }
      if (boundary === "restricted") {
        expect(view.result.current.data).toEqual(["One", "Two"]);
        act(() => gate.resolve());
        await waitFor(() =>
          expect(view.result.current.availability).toBe("restricted"),
        );
      }
      expect(view.result.current.data).toBeUndefined();
      expect(view.result.current.isPlaceholderData).toBe(false);
    } finally {
      gate.resolve();
    }
  },
);
