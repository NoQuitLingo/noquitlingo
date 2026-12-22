import { useEffect, useState } from "react";
import { apiErrorFromResponse, type PodcastCategory } from "@noquitlingo/api";
import { useCacheAdmission } from "@noquitlingo/shared";
import {
  CacheReadError,
  cacheReadErrorForStatus,
  type CacheResource,
} from "@noquitlingo/shared/client-cache";
import { authFetch, apiGet } from "../api/auth";
import { isDesktopRuntime } from "../utils/desktopBridge";
import { getWebClientCache } from "./webClientCache";

type OfflineShow = { title: string; author: string };
type Snapshot<T> = Pick<
  CacheResource<T>,
  "id" | "parameters" | "representation"
> & { project(value: unknown): T };

function list<T>(value: unknown, project: (row: Record<string, unknown>) => T) {
  if (!Array.isArray(value) || value.length > 100)
    throw new CacheReadError("invalid-response");
  return value.map((row: unknown) => {
    if (!row || typeof row !== "object" || Array.isArray(row))
      throw new CacheReadError("invalid-response");
    return project(row as Record<string, unknown>);
  });
}

function label(value: unknown): string {
  if (typeof value !== "string" || value.length > 512)
    throw new CacheReadError("invalid-response");
  return value;
}

export const podcastCategorySnapshot: Snapshot<PodcastCategory[]> = {
  id: "categories",
  representation: "podcast-categories-v1",
  project: (value) =>
    list(value, ({ slug, name }) => {
      if (typeof slug !== "string" || !/^[a-z0-9-]{1,80}$/.test(slug))
        throw new CacheReadError("invalid-response");
      return { slug, id: slug, name: label(name) };
    }),
};

export function podcastTrendingSnapshot(
  category: string | null,
  limit = 100,
  country = "US",
): Snapshot<OfflineShow[]> {
  return {
    id: "trending",
    representation: "podcast-trending-v1",
    parameters: { category, country, limit },
    project: (value) =>
      list(value, (row) => ({
        title: label(row.title),
        author: row.author == null ? "" : label(row.author),
      })),
  };
}

function resource<T>(
  snapshot: Snapshot<T>,
  fetch: CacheResource<T>["fetch"],
): CacheResource<T> {
  const { project, ...identity } = snapshot;
  return {
    ...identity,
    domain: "podcast-catalog",
    validate(value): value is T {
      try {
        return JSON.stringify(project(value)) === JSON.stringify(value);
      } catch {
        return false;
      }
    },
    fetch,
  };
}

/** Keep the live payload (and its artwork/actions) out of persistent storage.
 * This joins the existing live read without changing its Query refresh window. */
export async function loadPodcastDiscovery<Live, Saved>(
  path: string,
  signal: AbortSignal,
  snapshot: Snapshot<Saved>,
): Promise<Live> {
  if (!isDesktopRuntime()) return apiGet<Live>(path, { signal });
  const cache = getWebClientCache();
  if (!cache.getAdmission().scope) return apiGet<Live>(path, { signal });
  const live = Promise.resolve().then(async () => {
    const response = await authFetch(path, { signal });
    if (!response.ok)
      throw await apiErrorFromResponse(response, "Read failed.");
    return {
      data: (await response.json()) as Live,
      cacheable: !/(?:^|,)\s*no-store\b/i.test(
        response.headers.get("Cache-Control") ?? "",
      ),
    };
  });
  void cache
    .read(
      resource(snapshot, async () => {
        const result = await live.catch((error: unknown) => {
          const status = (error as { status?: unknown } | null)?.status;
          throw typeof status === "number"
            ? cacheReadErrorForStatus(status)
            : new CacheReadError("unavailable");
        });
        return {
          status: "modified",
          data: snapshot.project(result.data),
          cacheable: result.cacheable,
        };
      }),
      { force: true, signal },
    )
    .catch(() => {}); // Optional persistence cannot fail the connected read.
  return (await live).data;
}

export function usePodcastDiscoverySnapshot<T>(
  snapshot: Snapshot<T>,
  enabled: boolean,
): T | undefined {
  const cache = getWebClientCache();
  const admission = useCacheAdmission(cache);
  const [saved, setSaved] = useState<{
    admission: typeof admission;
    snapshot: Snapshot<T>;
    data: T;
  }>();
  useEffect(() => {
    setSaved(undefined);
    if (!enabled || !admission.scope) return;
    const lifetime = new AbortController();
    const { signal } = lifetime;
    void cache
      .read(
        resource(snapshot, async () => {
          throw new CacheReadError("unavailable");
        }),
        { cacheOnly: true, signal },
      )
      .then(({ data }) => {
        if (!signal.aborted && cache.getAdmission() === admission)
          setSaved({ admission, snapshot, data });
      })
      .catch(() => {});
    return () => lifetime.abort();
  }, [admission, cache, enabled, snapshot]);
  return enabled &&
    saved?.admission === admission &&
    saved.snapshot === snapshot
    ? saved.data
    : undefined;
}
