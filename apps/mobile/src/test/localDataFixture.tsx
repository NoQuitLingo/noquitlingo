import React from "react";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ClientReadCache } from "@noquitlingo/shared/client-cache";
import { bindLocalDataRuntime } from "@noquitlingo/shared/local-data";
import { createLocalSqliteFixture } from "../../../../packages/shared/src/localData/testing/sqliteFixture";

/** Native UI tests retain the actual SQL records across a connection/runtime reopen.
 * Reachability and preparation are explicit application-owner inputs, not tab state. */
export async function createMobileLocalFixture(cache: ClientReadCache) {
  const directory = mkdtempSync(join(tmpdir(), "noquitlingo-mobile-local-"));
  const filename = join(directory, "business.sqlite");
  let database = await createLocalSqliteFixture(filename);
  let runtime = bindLocalDataRuntime(cache, async () => database.storage);
  runtime.setAvailable(false);
  await runtime.context();
  const clients: QueryClient[] = [];
  const wrapper = ({ children }: { children: React.ReactNode }) => {
    const [client] = React.useState(() => {
      const value = new QueryClient({
        defaultOptions: { queries: { retry: false, gcTime: Infinity } },
      });
      clients.push(value);
      return value;
    });
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  };
  return {
    get runtime() {
      return runtime;
    },
    get storage() {
      return database.storage;
    },
    wrapper,
    async reopen(nextCache: ClientReadCache) {
      runtime.dispose();
      clients.splice(0).forEach((client) => client.clear());
      database.close();
      database = await createLocalSqliteFixture(filename);
      runtime = bindLocalDataRuntime(nextCache, async () => database.storage);
      runtime.setAvailable(false);
      await runtime.context();
    },
    dispose() {
      runtime.dispose();
      clients.splice(0).forEach((client) => client.clear());
      database.close();
      rmSync(directory, { recursive: true, force: true });
    },
  };
}
export type MobileLocalFixture = Awaited<
  ReturnType<typeof createMobileLocalFixture>
>;
