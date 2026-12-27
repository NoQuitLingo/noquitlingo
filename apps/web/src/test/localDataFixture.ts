import React from "react";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ClientReadCache } from "@noquitlingo/shared/client-cache";
import { bindLocalDataRuntime } from "@noquitlingo/shared/local-data";
import { createLocalSqliteFixture } from "../../../../packages/shared/src/localData/testing/sqliteFixture";

/** A business-data restart closes SQLite and binds a NEW cache admission to the
 * same file. Neither QueryClient reuse nor an HTTP cache read proves durability. */
export async function createWebLocalFixture(cache: ClientReadCache) {
  const directory = mkdtempSync(join(tmpdir(), "noquitlingo-web-business-"));
  const filename = join(directory, "business.sqlite");
  let database = await createLocalSqliteFixture(filename);
  let boundCache = cache;
  let runtime = bindLocalDataRuntime(cache, async () => database.storage);
  runtime.setAvailable(true);
  await runtime.context();
  let client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
  return {
    get runtime() {
      return runtime;
    },
    get storage() {
      return database.storage;
    },
    get client() {
      return client;
    },
    wrapper: ({ children }: { children: React.ReactNode }) =>
      React.createElement(QueryClientProvider, { client }, children),
    async reopen(nextCache: ClientReadCache, available = false) {
      if (nextCache === boundCache)
        throw new Error("A restart requires a new cache admission");
      runtime.dispose();
      client.clear();
      database.close();
      database = await createLocalSqliteFixture(filename);
      boundCache = nextCache;
      runtime = bindLocalDataRuntime(nextCache, async () => database.storage);
      runtime.setAvailable(available);
      await runtime.context();
      client = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } },
      });
    },
    dispose() {
      runtime.dispose();
      client.clear();
      database.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
export type WebLocalFixture = Awaited<ReturnType<typeof createWebLocalFixture>>;

/** Saved records are projected by their feature owner, even when the upstream
 * account response forbids disposable HTTP caching. */
export const businessJson = (value: unknown) =>
  Response.json(value, {
    headers: { "Cache-Control": "private, no-store" },
  });
