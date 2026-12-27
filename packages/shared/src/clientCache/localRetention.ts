import { CacheReadError } from "./errors";

/** Only parsed at an explicitly trusted backend/delivery seam. Never from an
 * arbitrary remote image, descriptor, capability, or control response. */
export interface LocalContentRetention {
  kind: "revision";
  key: string;
  revision: string;
  etag: string;
}

export const chapterContentKey = (source: string, sentences: boolean) =>
  `chapter-core/${encodeURIComponent(source)}/${sentences ? "core-sentences" : "core"}`;

export function validContentRetention(
  value: unknown,
): value is LocalContentRetention {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as LocalContentRetention;
  return (
    Object.keys(item).every((key) =>
      ["kind", "key", "revision", "etag"].includes(key),
    ) &&
    item.kind === "revision" &&
    typeof item.key === "string" &&
    /^[\x21-\x7e]{1,8192}$/.test(item.key) &&
    typeof item.revision === "string" &&
    /^[a-zA-Z0-9:_@.\-]{1,200}$/.test(item.revision) &&
    typeof item.etag === "string" &&
    /^(?:W\/)?"(?:reading-core-v1-)?[a-f0-9]{64}"$/.test(item.etag)
  );
}

/** SQLite stores the bounded marker as JSON; old rows have no marker. */
export function restoreRetention<T extends { retention?: unknown }>(
  row: T,
): T & { retention?: LocalContentRetention } {
  let value = row.retention;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      value = undefined;
    }
  }
  const { retention: _ignored, ...rest } = row;
  return {
    ...rest,
    ...(validContentRetention(value) ? { retention: value } : {}),
  } as T & { retention?: LocalContentRetention };
}

export function hasRevisionRetention(
  entry: { retention?: unknown; etag?: string } | null | undefined,
): boolean {
  return (
    !!entry &&
    validContentRetention(entry.retention) &&
    (entry.etag === undefined || entry.etag === entry.retention.etag)
  );
}

export function readContentRetention(
  headers: Headers,
  expected: {
    key: string;
    revision?: string;
    previous?: LocalContentRetention;
  },
): LocalContentRetention | undefined {
  const marker = headers.get("X-NoQuitLingo-Local-Retention");
  if (marker === null) return undefined; // Old/unapproved responses stay temporary.
  const directives = (headers.get("Cache-Control") ?? "")
    .toLowerCase()
    .split(",")
    .map((s) => s.trim());
  const item = {
    kind: "revision" as const,
    key: headers.get("X-NoQuitLingo-Content-Key"),
    revision: headers.get("X-NoQuitLingo-Content-Revision"),
    etag: headers.get("ETag"),
  };
  if (
    marker !== "v1" ||
    !directives.includes("private") ||
    !directives.includes("max-age=0") ||
    directives.includes("public") ||
    directives.some((value) => /^no-store(?:\s|=|$)/.test(value)) ||
    !validContentRetention(item) ||
    item.key !== expected.key ||
    (expected.revision !== undefined && item.revision !== expected.revision) ||
    (expected.previous !== undefined &&
      (item.key !== expected.previous.key ||
        item.revision !== expected.previous.revision ||
        item.etag !== expected.previous.etag))
  ) {
    throw new CacheReadError("invalid-response");
  }
  return item;
}
