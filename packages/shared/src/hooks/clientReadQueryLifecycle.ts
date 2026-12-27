import { QueryClient } from "@tanstack/react-query";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { CacheDomain } from "../clientCache/types";

export const clientReadQueryMeta = (
  scope: string | null,
  domain: CacheDomain,
  shape: "live" | "single" | "infinite" = "live",
) => ({
  noQuitLingoClientRead: { scope, domain, shape },
});

/** Mounted hooks coordinate their own visible reset/denial. This app-level
 * owner removes detached query snapshots too; otherwise a fresh Query result
 * could resurrect a deleted resource without consulting the domain cache. */
export function bindClientReadQueryCache(
  client: QueryClient,
  cache: ClientReadCache,
) {
  return cache.subscribe((change) => {
    client.removeQueries({
      predicate: (query) => {
        const meta = query.meta?.noQuitLingoClientRead as
          | ReturnType<typeof clientReadQueryMeta>["noQuitLingoClientRead"]
          | undefined;
        if (!meta) return false;
        if (change.kind === "scope") return meta.scope !== change.scope;
        if (query.getObserversCount() !== 0) return false;
        return (
          meta.scope === change.scope &&
          (!change.domains || change.domains.includes(meta.domain))
        );
      },
    });
  });
}

/** Non-Query hosts can use the same hooks with an explicitly owned client.
 * No global provider, second persister, or platform dependency is needed. */
export function createClientReadQueryClient(cache: ClientReadCache) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const unsubscribe = bindClientReadQueryCache(client, cache);
  client.mount();
  return {
    client,
    dispose() {
      unsubscribe();
      client.unmount();
      client.clear();
    },
  };
}
