import type { SourceOpenResponse } from "@lumoralingo/api";

const modes: Record<string, RegExp> = {
  reading: /^\/reading$/,
  sentence_study: /^\/sentence-study$/,
  podcast_normal: /^\/podcast\/feed\/[1-9][0-9]*$/,
  podcast_intensive: /^\/player\/podcast\/[1-9][0-9]*$/,
  audiobook_casual: /^\/audiobook\/[^/?#\\]+$/,
  audiobook_timeline: /^\/player\/audiobook\/[^/?#\\]+$/,
};
const queryKeys = new Set(["book_id", "resume_episode", "mode"]);
/** Trusted navigation data is still projected: no origin, credentials, arbitrary
 * query keys, filesystem paths or authority to execute an online operation. */
export function projectSourceOpenTarget(
  value: unknown,
  mode: string,
): SourceOpenResponse | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return undefined;
  const row = value as Record<string, unknown>;
  if (
    !Object.hasOwn(modes, mode) ||
    typeof row.path !== "string" ||
    row.path.length > 2048 ||
    !modes[mode].test(row.path) ||
    /[\x00-\x20\\]/.test(row.path)
  )
    return undefined;
  const query: Record<string, string> = {};
  if (row.query != null) {
    if (typeof row.query !== "object" || Array.isArray(row.query))
      return undefined;
    for (const [key, value] of Object.entries(row.query)) {
      if (
        !queryKeys.has(key) ||
        typeof value !== "string" ||
        !value ||
        value.length > 4096 ||
        /[\x00-\x1f]/.test(value)
      )
        return undefined;
      query[key] = value;
    }
  }
  if ((mode === "reading" || mode === "sentence_study") && !query.book_id)
    return undefined;
  return {
    path: row.path,
    query,
    ...(typeof row.canonical_source_id === "string" &&
    row.canonical_source_id.length <= 4096
      ? { canonical_source_id: row.canonical_source_id }
      : {}),
    ...(typeof row.document_revision === "string" &&
    /^[a-zA-Z0-9:_@.\-]{1,200}$/.test(row.document_revision)
      ? { document_revision: row.document_revision }
      : {}),
  };
}
