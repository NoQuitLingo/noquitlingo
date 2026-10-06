// @vitest-environment jsdom
import { useEffect } from "react";
import { cleanup, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import { performanceProfileResource } from "../clientCache/resources/statistics";
import { useLocalSnapshotQuery } from "./useLocalSnapshotModel";

const owner = vi.hoisted(() => ({
  refresh: vi.fn(),
  data: undefined as unknown,
}));
vi.mock("../localData/runtime", () => ({ getLocalDataRuntime: () => ({}) }));
vi.mock("./useLocalDataResource", () => ({
  useLocalDataResource: () => ({
    data: owner.data,
    failure: null,
    refreshStatus: "idle",
    isLoading: false,
    availability: "ready",
    coverage: "complete",
    refresh: owner.refresh,
    revalidate: owner.refresh,
  }),
}));

const cache = {} as ClientReadCache;
const resource = performanceProfileResource(async () => new Response());
function useQuery() {
  return useLocalSnapshotQuery({ feature: "statistics", cache, resource });
}

describe("local snapshot query action identity", () => {
  afterEach(cleanup);
  beforeEach(() => {
    owner.data = undefined;
    owner.refresh
      .mockReset()
      .mockResolvedValue({ data: { data: { saved: true } } });
  });

  it("keeps refetch stable when committed data causes a render", async () => {
    const hook = renderHook(useQuery);
    const refetch = hook.result.current.refetch;
    owner.data = { saved: true };
    hook.rerender();
    expect(hook.result.current.refetch).toBe(refetch);
    await expect(refetch()).resolves.toEqual({ data: { saved: true } });
    expect(owner.refresh).toHaveBeenCalledTimes(1);
  });

  it("keeps explicit acquisition failure visible alongside retained committed data", async () => {
    const error = new Error("unavailable");
    owner.refresh.mockResolvedValue({
      data: { data: { saved: true } },
      isError: true,
      error,
    });
    const hook = renderHook(useQuery);
    await expect(hook.result.current.refetch()).resolves.toEqual({
      data: { saved: true },
      isError: true,
      error,
    });
  });

  it("calls the latest committed refresh without changing action identity", async () => {
    const hook = renderHook(useQuery);
    const refetch = hook.result.current.refetch,
      firstOwner = owner.refresh;
    owner.refresh = vi
      .fn()
      .mockResolvedValue({ data: { data: { latest: true } } });
    hook.rerender();
    expect(hook.result.current.refetch).toBe(refetch);
    await expect(refetch()).resolves.toEqual({ data: { latest: true } });
    expect(owner.refresh).toHaveBeenCalledOnce();
    expect(firstOwner).not.toHaveBeenCalled();
  });

  it("does not retrigger a focused consumer on each local observation", () => {
    const onFocus = vi.fn();
    const hook = renderHook(() => {
      const query = useQuery();
      useEffect(() => {
        onFocus();
      }, [query.refetch]);
      return query;
    });
    owner.data = { saved: true };
    hook.rerender();
    hook.rerender();
    expect(onFocus).toHaveBeenCalledTimes(1);
  });
});
