const STATIC_READING_DIAGNOSTIC_API_PATHS = new Set([
  "/api/content/activity",
  "/api/content/asset",
  "/api/content/bundle",
  "/api/content/continue",
  "/api/content/progress",
  "/api/content/units/epub",
  "/api/contextual-lookup/follow-up",
  "/api/dictionary/sources",
  "/api/learning/highlight-state",
  "/api/reading-review/queue",
  "/api/sentence-study/detect-collocations",
  "/api/sentence-study/detect-collocations-batch",
  "/api/sentence-study/explain-word",
  "/api/sentence-study/prefetch-collocations",
  "/api/sentence-study/record",
  "/api/sentence-study/review-evidence",
  "/api/sentence-study/simplify",
  "/api/settings/preferences",
  "/api/speech-synthesis",
  "/api/vocabulary/log",
  "/api/vocabulary/logs",
  "/api/vocabulary/unfamiliar-items",
]);

const DYNAMIC_READING_DIAGNOSTIC_API_PATHS: Array<[RegExp, string]> = [
  [
    /^\/api\/dictionary\/sources\/lookup\/[^/]+$/,
    "/api/dictionary/sources/lookup/{value}",
  ],
  [
    /^\/api\/dictionary\/sources\/[^/]+\/lookup\/[^/]+$/,
    "/api/dictionary/sources/{value}/lookup/{value}",
  ],
  [
    /^\/api\/dictionary\/sources\/[^/]+\/assets(?:\/.*)?$/,
    "/api/dictionary/sources/{value}/assets/{value}",
  ],
  [
    /^\/api\/sentence-study\/[^/]+\/(progress|study-highlights)$/,
    "/api/sentence-study/{value}/$1",
  ],
  [/^\/api\/study-basket\/[^/]+\/[^/]+$/, "/api/study-basket/{value}/{value}"],
  [/^\/api\/vocabulary\/logs\/[^/]+$/, "/api/vocabulary/logs/{id}"],
  [
    /^\/api\/reading-review\/items\/[^/]+\/sessions$/,
    "/api/reading-review/items/{id}/sessions",
  ],
  [
    /^\/api\/reading-review\/sessions\/[^/]+\/(signals|progress|complete)$/,
    "/api/reading-review/sessions/{id}/$1",
  ],
  [
    /^\/api\/content-review\/items\/[^/]+(?:\/(signals|sessions|complete|abandon))?$/,
    "/api/content-review/items/{id}/$1",
  ],
  [
    /^\/api\/content-review\/items\/[^/]+\/sessions\/[^/]+\/progress$/,
    "/api/content-review/items/{id}/sessions/{id}/progress",
  ],
  [
    /^\/api\/content\/audiobook\/[^/]+(?:\/(audio|transcribe|progress))?$/,
    "/api/content/audiobook/{value}/$1",
  ],
  [/^\/api\/context\/id\/[^/]+$/, "/api/context/id/{id}"],
  [
    /^\/api\/context\/[^/]+(?:\/(extract|progress))?$/,
    "/api/context/{value}/$1",
  ],
];

/**
 * Converts a request URL to a small allowlisted route template. Unknown paths
 * collapse completely so a future endpoint cannot accidentally upload a word,
 * title, source id, asset name, or other user-controlled path segment.
 */
export function sanitizeReadingDiagnosticApiPath(path: string) {
  const rawPathname = path.split("?", 1)[0] || "/api/unknown";
  const pathname =
    rawPathname.length > 1 && rawPathname.endsWith("/")
      ? rawPathname.slice(0, -1)
      : rawPathname;
  if (STATIC_READING_DIAGNOSTIC_API_PATHS.has(pathname)) return pathname;

  for (const [pattern, template] of DYNAMIC_READING_DIAGNOSTIC_API_PATHS) {
    if (!pattern.test(pathname)) continue;
    return pathname.replace(pattern, template).replace(/\/$/, "");
  }
  return "/api/unknown";
}
