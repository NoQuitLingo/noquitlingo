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
const audiobookLibrary: readonly CacheDomain[] = [
  "navigation",
  "player-core",
  "user-state-preview",
];
type Mutation = Pick<ApiMutation, "method" | "path" | "contentProgress">;

/** The retained bookmark/display owners can route this accepted identity exactly.
 * Activity and other media progress keep their distinct server effects. */
export function isReadingBookmarkMutation(event: Mutation): boolean {
  return (
    !!event.contentProgress &&
    ["epub", "plain_text"].includes(event.contentProgress.sourceType) &&
    /^(?:PUT \/api\/content\/progress|POST \/api\/content\/progress\/(?:replay|sync))$/.test(
      `${event.method} ${event.path}`,
    )
  );
}
export function isAudiobookProgressMutation({
  method,
  path,
}: Mutation): boolean {
  return (
    method === "PUT" &&
    /^\/api\/content\/audiobook\/[^/]+\/progress$/.test(path)
  );
}

type Change = {
  domains: readonly CacheDomain[];
  mode: "refresh" | "invalidate";
  localMode?: "refresh";
};
const refresh = (domains: readonly CacheDomain[]): Change => ({
  domains,
  mode: "refresh",
});
const invalidate = (
  domains: readonly CacheDomain[],
  localMode?: "refresh",
): Change => ({
  domains,
  mode: "invalidate",
  ...(localMode ? { localMode } : {}),
});

/** Intent belongs to the authoritative operation, never to a guessed property
 * of its domain list. Metadata can change without withdrawing source content. */
function changeForMutation(event: Mutation): Change | null {
  const { method, path } = event;
  if (
    /^(?:PUT \/api\/content\/progress|POST \/api\/content\/progress\/(?:replay|sync)|POST \/api\/content\/activity)$/.test(
      `${method} ${path}`,
    )
  )
    return refresh(progress);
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
      /^\/api\/content-review\/podcast\/[^/]+\/enqueue$/.test(path)) ||
    // Disclosure/start commands suppress notifications at the evidence owner.
    // Completion affects review/statistics, never the canonical reading core.
    (method === "POST" && path === "/api/learning/local/evidence")
  )
    return method === "DELETE" ? invalidate(learning) : refresh(learning);
  if (
    (method === "POST" &&
      /^\/api\/podcast\/(?:session\/(?:start|ingest|end)-v2|episode\/\d+\/(?:position\/(?:sync|completion-sync|progress-repair)|listening\/native-catchup))$/.test(
        path,
      )) ||
    isAudiobookProgressMutation(event)
  )
    return refresh(progress);
  if (
    method === "POST" &&
    /^\/api\/podcast\/(?:subscribe|opml\/import(?:\/stream)?|feed\/\d+\/refresh)$/.test(
      path,
    )
  )
    return refresh(podcast);
  if (
    method === "POST" &&
    /^\/api\/podcast\/feed\/\d+\/episode-import\/retry$/.test(path)
  )
    return refresh(["podcast-catalog"]);
  if (method === "DELETE" && /^\/api\/podcast\/feed\/\d+$/.test(path))
    return invalidate(podcast, "refresh");
  if (
    /^\/api\/podcast\/(?:playlists(?:\/|$)|episode\/\d+\/favorite$)/.test(path)
  )
    return refresh(["podcast-catalog", "user-state-preview"]);
  if (
    method === "POST" &&
    /^\/api\/content\/library-collections\/ai\/(?:pending\/)?apply$/.test(path)
  )
    return refresh(["navigation", "user-state-preview"]);
  if (
    method === "POST" &&
    /^\/api\/content\/uploads\/sessions\/[^/]+\/complete$/.test(path)
  )
    return refresh(audiobookLibrary);
  if (
    (method === "POST" &&
      (path === "/api/content/index/refresh" ||
        path === "/api/content/uploads")) ||
    (method === "DELETE" &&
      /^\/api\/content\/library-entries\/(?:reading|comic|audiobook)\/[^/]+$/.test(
        path,
      )) ||
    (/^(?:POST|DELETE)$/.test(method) &&
      /^\/api\/(?:shelf\/items\/\d+\/(?:prepare-mode|download)|downloads\/\d+(?:\/verify)?)$/.test(
        path,
      ))
  )
    return invalidate(library, "refresh");
  if (method === "POST" && /^\/api\/content\/ocr\/(?:scan|jobs)$/.test(path))
    return refresh(["ocr-result"]);
  if (/^\/api\/dictionary\/(?:sources|local-imports\/jobs)(?:\/|$)/.test(path))
    return invalidate(["dictionary"]);
  if (/^\/api\/settings\/(?:wordbooks|preferences)(?:\/|$)/.test(path))
    return invalidate(["dictionary", "user-state-preview"]);
  if (
    (method === "POST" && path === "/api/analytics/events/batch") ||
    (method === "PUT" && path === "/api/voice-session/heartbeat") ||
    (method === "POST" && path === "/api/voice-session/end")
  )
    return refresh(["statistics"]);
  return null;
}

/** Domain selection for secondary readers that do not own mutation delivery. */
export function cacheDomainsForMutation(
  event: Mutation,
): readonly CacheDomain[] {
  return changeForMutation(event)?.domains ?? [];
}

/** These successful mutations already publish through the durable feature or
 * preference owner. Keep the legacy map only for clients without that runtime. */
function hasLocalRecordOwner(event: Mutation): boolean {
  const { method, path } = event;
  return (
    isReadingBookmarkMutation(event) ||
    (method === "PUT" && path === "/api/vocabulary/mastery") ||
    /^\/api\/settings\/(?:wordbooks|preferences)(?:\/|$)/.test(path) ||
    path === "/api/content/notes/local-command" ||
    path === "/api/podcast/local-list-command" ||
    path === "/api/learning/local/evidence" ||
    path === "/api/podcast-review/local/evidence"
  );
}

/** Install once at composition. Metadata edits in the migrated product are
 * refresh hints, not authority to withdraw revision-bound content. Explicit
 * denial/account retirement and dictionary removal retain their own boundaries. */
export function bindClientCacheMutations(
  cache: ClientReadCache,
  options: { localRecords?: boolean } = {},
): () => void {
  return subscribeApiMutations((event) => {
    if (options.localRecords && hasLocalRecordOwner(event)) return;
    const change = changeForMutation(event);
    if (!change) return;
    const mode = options.localRecords
      ? (change.localMode ?? change.mode)
      : change.mode;
    // Retained Navigation refreshes Continue directly. The broad preview
    // domain also owns library classification, which a cursor cannot change.
    const domains =
      options.localRecords && isAudiobookProgressMutation(event)
        ? (["statistics"] as const)
        : change.domains;
    if (mode === "invalidate") void cache.invalidateScope(event.scope, domains);
    else void cache.refreshScope(event.scope, domains);
  });
}
