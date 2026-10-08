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
  refreshStatus: "idle" as "idle" | "running" | "failed",
}));
vi.mock("../localData/runtime", () => ({ getLocalDataRuntime: () => ({}) }));
vi.mock("./useLocalDataResource", () => ({
  useLocalDataResource: () => ({
    data: owner.data,
    failure: null,
    refreshStatus: owner.refreshStatus,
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
    owner.refreshStatus = "idle";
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

  it("reports a retained refresh failure once across redraws and reports a later failure again", () => {
    owner.data = { saved: true };
    const reportFailure = vi.fn();
    const hook = renderHook(() => {
      const query = useQuery();
      useEffect(() => {
        if (query.error) reportFailure(query.error);
      }, [query.error]);
      return query;
    });
    owner.refreshStatus = "failed";
    hook.rerender();
    const failure = hook.result.current.error;
    expect(failure).toMatchObject({ code: "unavailable" });
    expect(hook.result.current.data).toEqual({ saved: true });
    expect(reportFailure).toHaveBeenCalledOnce();

    hook.rerender();
    hook.rerender();
    hook.rerender();
    expect(reportFailure).toHaveBeenCalledOnce();
    expect(hook.result.current.error).toBe(failure);
    expect(owner.refresh).not.toHaveBeenCalled();

    owner.refreshStatus = "running";
    hook.rerender();
    expect(hook.result.current.error).toBeNull();
    owner.refreshStatus = "failed";
    hook.rerender();
    expect(reportFailure).toHaveBeenCalledTimes(2);
    expect(hook.result.current.error).not.toBe(failure);
    owner.refreshStatus = "idle";
    hook.rerender();
    expect(hook.result.current.error).toBeNull();
    expect(hook.result.current.data).toEqual({ saved: true });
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
