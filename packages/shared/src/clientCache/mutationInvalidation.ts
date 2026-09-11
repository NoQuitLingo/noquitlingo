import { subscribeApiMutations, type ApiMutation } from "@lumoralingo/api";
import type { ClientReadCache } from "./clientReadCache";
import type { CacheDomain } from "./types";

const learning: readonly CacheDomain[] = [
  "user-state-preview",
  "statistics",
  "review-preview",
];
const progress: readonly CacheDomain[] = ["user-state-preview", "statistics"];
const library: readonly CacheDomain[] = [
  "navigation",
  "reading-core",
  "player-core",
  "visual-content",
  "ocr-result",
  "user-state-preview",
];
const podcast: readonly CacheDomain[] = [
  "podcast-catalog",
  "navigation",
  "user-state-preview",
];

/** Explicit domain map, not a blanket cache-all-GET / invalidate-all-POST layer. */
export function cacheDomainsForMutation({
  method,
  path,
}: Pick<ApiMutation, "method" | "path">): readonly CacheDomain[] {
  if (
    /^(?:PUT \/api\/content\/progress|POST \/api\/content\/progress\/replay|POST \/api\/content\/activity)$/.test(
      `${method} ${path}`,
    )
  )
    return progress;
  if (
    /^(?:PUT \/api\/vocabulary\/mastery|POST \/api\/vocabulary\/log)$/.test(
      `${method} ${path}`,
    ) ||
    (method === "POST" &&
      /^\/api\/(?:sentence-study\/(?:record|review-evidence)|review\/(?:create|complete|correct))$/.test(
        path,
      )) ||
    (/^(?:POST|PUT|DELETE)$/.test(method) &&
      /^\/api\/(?:reading-review|content-review|podcast-review)\/(?:items|sessions|plans|clips|progress|complete|start)(?:\/|$)/.test(
        path,
      )) ||
    (method === "POST" &&
      /^\/api\/content-review\/podcast\/[^/]+\/enqueue$/.test(path))
  )
    return learning;
  if (
    (method === "POST" &&
      /^\/api\/podcast\/(?:session\/(?:start|ingest|end)-v2|episode\/\d+\/(?:position\/(?:sync|completion-sync|progress-repair)|listening\/native-catchup))$/.test(
        path,
      )) ||
    (method === "PUT" &&
      /^\/api\/content\/audiobook\/[^/]+\/progress$/.test(path))
  )
    return progress;
  if (
    (method === "POST" &&
      /^\/api\/podcast\/(?:subscribe|opml\/import(?:\/stream)?|feed\/\d+\/refresh)$/.test(
        path,
      )) ||
    (method === "DELETE" && /^\/api\/podcast\/feed\/\d+$/.test(path))
  )
    return podcast;
  if (
    /^\/api\/podcast\/(?:playlists(?:\/|$)|episode\/\d+\/favorite$)/.test(path)
  )
    return ["podcast-catalog", "user-state-preview"];
  if (
    (method === "POST" &&
      /^\/api\/content\/(?:library-collections\/ai\/(?:pending\/)?apply|index\/refresh)$/.test(
        path,
      )) ||
    (/^(?:POST|DELETE)$/.test(method) &&
      /^\/api\/(?:shelf\/items\/\d+\/(?:prepare-mode|download)|downloads\/\d+(?:\/verify)?)$/.test(
        path,
      ))
  )
    return library;
  if (method === "POST" && /^\/api\/content\/ocr\/(?:scan|jobs)$/.test(path))
    return ["ocr-result"];
  if (/^\/api\/dictionary\/(?:sources|local-imports\/jobs)(?:\/|$)/.test(path))
    return ["dictionary"];
  if (/^\/api\/settings\/(?:wordbooks|preferences)(?:\/|$)/.test(path))
    return ["dictionary", "user-state-preview"];
  if (
    (method === "POST" && path === "/api/analytics/events/batch") ||
    (method === "PUT" && path === "/api/voice-session/heartbeat") ||
    (method === "POST" && path === "/api/voice-session/end")
  )
    return ["statistics"];
  return [];
}

/** Install once at the runtime owner so changes invalidate unmounted screens too. */
export function bindClientCacheMutations(cache: ClientReadCache): () => void {
  return subscribeApiMutations((event) => {
    const domains = cacheDomainsForMutation(event);
    if (!domains.length) return;
    // Source replacement/removal and dictionary configuration still withdraw
    // content. Favorites and playlist membership do not delete source content.
    const removesContent =
      event.method === "DELETE" &&
      !/^\/api\/podcast\/(?:playlists(?:\/|$)|episode\/\d+\/favorite$)/.test(
        event.path,
      );
    if (
      removesContent ||
      domains.includes("reading-core") ||
      domains.includes("dictionary")
    )
      void cache.invalidateScope(event.scope, domains);
    else void cache.refreshScope(event.scope, domains);
  });
}
