import {
  MEDIA_CACHE_LIMITS,
  type CachedImageMime,
  type MediaEntry,
  type MediaCacheLimits,
} from "./types";
import { hasRevisionRetention } from "../localRetention";

export const isMediaFileId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{32,64}\.image$/.test(value);
export const isOwnedMediaFileId = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{32,64}\.image(?:\.tmp)?$/.test(value);
export const isMediaKey = (value: unknown): value is string =>
  typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

/** Reject HTML/JSON error bodies and SVG active content, not merely small files. */
export function sniffCachedImage(
  bytes: Uint8Array,
  limits: MediaCacheLimits = MEDIA_CACHE_LIMITS,
): CachedImageMime | null {
  if (bytes.byteLength < 12 || bytes.byteLength > limits.maxEntryBytes)
    return null;
  const at = (offset: number, text: string) =>
    [...text].every(
      (char, index) => bytes[offset + index] === char.charCodeAt(0),
    );
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return "image/jpeg";
  if (
    [137, 80, 78, 71, 13, 10, 26, 10].every(
      (value, index) => bytes[index] === value,
    )
  )
    return "image/png";
  if (at(0, "GIF87a") || at(0, "GIF89a")) return "image/gif";
  if (at(0, "RIFF") && at(8, "WEBP")) return "image/webp";
  if (at(4, "ftyp") && (at(8, "avif") || at(8, "avis"))) return "image/avif";
  return null;
}

export function isMediaEntry(
  entry: MediaEntry,
  limits: MediaCacheLimits = MEDIA_CACHE_LIMITS,
): boolean {
  return (
    typeof entry.scope === "string" &&
    entry.scope.length > 0 &&
    entry.scope.length <= 4096 &&
    isMediaKey(entry.key) &&
    isMediaFileId(entry.fileId) &&
    [
      "image/jpeg",
      "image/png",
      "image/webp",
      "image/gif",
      "image/avif",
    ].includes(entry.mime) &&
    Number.isSafeInteger(entry.bytes) &&
    entry.bytes >= 12 &&
    entry.bytes <= limits.maxEntryBytes &&
    [entry.validatedAt, entry.accessedAt, entry.retainUntil].every(
      (time) => Number.isSafeInteger(time) && time >= 0,
    ) &&
    (entry.retention === undefined || hasRevisionRetention(entry)) &&
    (hasRevisionRetention(entry) || entry.retainUntil > entry.validatedAt) &&
    [entry.etag, entry.lastModified].every(
      (value) =>
        value == null ||
        (typeof value === "string" &&
          value.length <= 2048 &&
          !/[\r\n]/.test(value)),
    )
  );
}

/** Tokens may be removed ONLY from our backend's ordinary protected asset URLs.
 * Arbitrary signed CDN/discovery links must use their existing transient owner. */
export function createMediaDescriptor(
  input: string,
  backend: string,
  version?: string | number,
): string | null {
  try {
    const base = new URL(backend.endsWith("/") ? backend : `${backend}/`);
    const url = new URL(input, base);
    if (
      !["http:", "https:"].includes(url.protocol) ||
      url.username ||
      url.password ||
      input.length > 8192
    )
      return null;
    const basePath = base.pathname.replace(/\/+$/, "");
    const own =
      url.origin === base.origin &&
      (url.pathname === basePath || url.pathname.startsWith(`${basePath}/`));
    const path = own ? url.pathname.slice(basePath.length) : url.pathname;
    const protectedAsset =
      own &&
      /^\/api\/(?:content\/(?:asset(?:$|\/)|delivery\/cover\/[1-9]\d{0,9}\/cover-(?:thumb|large)$|audiobook\/(?:books\/[^/]+|[^/]+)\/cover(?:$|\/))|podcast\/(?:feed|episode)\/\d+\/artwork(?:$|\/))/.test(
        path,
      );
    for (const key of [...url.searchParams.keys()]) {
      if (
        /^(?:token|access[_-]?token|refresh[_-]?token|authorization|password|signature|sig|x-amz-.+|x-goog-.+)$/i.test(
          key,
        )
      ) {
        if (protectedAsset && /^(?:token|access_token)$/i.test(key))
          url.searchParams.delete(key);
        else return null;
      }
      if (own && ["local_profile", "local_profile_id", "_auth"].includes(key))
        url.searchParams.delete(key);
    }
    url.searchParams.sort();
    if (
      version != null &&
      ((typeof version !== "string" && typeof version !== "number") ||
        String(version).length > 256 ||
        (typeof version === "number" && !Number.isFinite(version)))
    )
      return null;
    // Both managed and local shelf URLs carry their cover version in v.
    // The thumbnail recipe also passes it separately; cards use just the URL.
    const versionedCover =
      own &&
      (/^\/api\/content\/delivery\/cover\/[1-9]\d{0,9}\/cover-(?:thumb|large)$/.test(
        path,
      ) ||
        (path === "/api/content/asset" &&
          /^(?:local-book|comic):.+:0$/.test(
            url.searchParams.get("source_id") ?? "",
          ) &&
          /^cover-(?:thumb|large)$/.test(url.searchParams.get("path") ?? "")));
    const publication = url.searchParams.get("v");
    if (versionedCover && publication) {
      if (
        url.searchParams.getAll("v").length !== 1 ||
        (version != null && String(version) !== publication)
      )
        return null;
    }
    return JSON.stringify([
      "cover-v1",
      own ? "backend" : url.origin,
      path,
      url.search,
      versionedCover && publication ? null : (version ?? null),
    ]);
  } catch {
    return null;
  }
}
export function isMediaInvalidation(
  value: unknown,
): value is import("./types").MediaInvalidation {
  if (!value || typeof value !== "object") return false;
  const change = value as import("./types").MediaInvalidation;
  return (
    typeof change.scope === "string" &&
    change.scope.length > 0 &&
    change.scope.length <= 4096 &&
    !change.scope.includes("\0") &&
    (change.key === undefined || isMediaKey(change.key)) &&
    (change.reason === undefined ||
      ["unauthorized", "forbidden", "not-found", "revision-changed"].includes(
        change.reason,
      ))
  );
}
