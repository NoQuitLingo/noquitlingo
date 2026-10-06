// @vitest-environment jsdom
import React from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, expect, it } from "vitest";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { createCacheScope } from "../clientCache/identity";
import { CacheReadError } from "../clientCache/errors";
import { projectedRecord } from "../localData/records";
import type { LocalResource } from "../localData/contracts";
import { createHookLocalDataFixture } from "./testing/localDataFixture";
import { useLocalDataResource } from "./useLocalDataResource";

afterEach(cleanup);
it("reports failed explicit acquisition even when the local reread succeeds", async () => {
  const cache = new ClientReadCache(createMemoryCacheStorage());
  cache.setScope(createCacheScope("https://backend.test", "alice"));
  const fixture = await createHookLocalDataFixture(cache);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  let fail = false;
  const resource: LocalResource<{ saved: boolean }> = {
    feature: "navigation",
    id: "navigation:failure-regression",
    collections: ["resource-snapshots"],
    async read(context) {
      const page = await context.query({
        collection: "resource-snapshots",
        parent: "failure-regression",
        limit: 1,
      });
      return {
        data: page.records[0]?.value as { saved: boolean } | undefined,
        complete: !!page.records.length,
      };
    },
    async synchronize(context) {
      if (fail) throw new Error("private provider path /api/secret");
      await context.commit({
        origin: "remote",
        upserts: [
          projectedRecord(
            "resource-snapshots",
            "failure-regression",
            { saved: true },
            { parent: "failure-regression" },
          ),
        ],
      });
    },
  };
  try {
    await fixture.runtime.synchronize(resource, true);
    fixture.runtime.setAvailable(false);
    const hook = renderHook(
      () => useLocalDataResource({ runtime: fixture.runtime, resource }),
      {
        wrapper: ({ children }) => (
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        ),
      },
    );
    await waitFor(() =>
      expect(hook.result.current.data).toEqual({ saved: true }),
    );
    fail = true;
    fixture.runtime.setAvailable(true);
    let result!: Awaited<ReturnType<typeof hook.result.current.refresh>>;
    await act(async () => {
      result = await hook.result.current.refresh();
    });
    expect(result.isError).toBe(true);
    expect(result.isSuccess).toBe(false);
    expect(result.error).toBeInstanceOf(CacheReadError);
    expect(result.error).toMatchObject({ code: "unavailable" });
    expect(result.error?.message).not.toContain("private provider");
    expect(hook.result.current.data).toEqual({ saved: true });
    hook.unmount();
  } finally {
    client.clear();
    fixture.dispose();
    cache.dispose();
  }
});
