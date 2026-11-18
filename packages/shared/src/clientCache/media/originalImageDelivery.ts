/** The bounded ORIGINAL lane is advertised by the backend, never synthesized
 * from a source ID or archive path. Covers retain their separate WebP profile. */
export const ORIGINAL_IMAGE_DELIVERY_MAX_BYTES = 2 * 1024 * 1024;
export const ORIGINAL_IMAGE_DELIVERY_MIME_TYPES = Object.freeze([
  "image/jpeg",
  "image/png",
  "image/webp",
] as const);

const platformAuth = [
  "token",
  "access_token",
  "local_profile",
  "local_profile_id",
  "_auth",
];
const digest = /^[a-f0-9]{64}$/;
const comicRevision = /^sha256:[a-f0-9]{64}$/;

/** Internal transport target. Not an authorization grant or a persisted DTO. */
export function originalImageDeliveryTargetFor(
  uri: string,
  backend: string,
  allowPlatformAuth = false,
): {
  kind: "original-image";
  url: string;
  origin: string;
  item: number;
  variant: string;
  revision: string;
} | null {
  try {
    if (uri.length > 8192 || /[\\\s#]/.test(uri)) return null;
    const base = new URL(backend);
    if (
      !["https:", "http:"].includes(base.protocol) ||
      (backend !== base.origin && backend !== `${base.origin}/`)
    )
      return null;
    const url = new URL(uri, base);
    const relative = `${url.pathname}${url.search}`;
    if (
      url.origin !== base.origin ||
      (uri !== relative && uri !== `${base.origin}${relative}`)
    )
      return null;
    const match =
      /^\/api\/content\/delivery\/image\/([1-9][0-9]{0,9})\/(pages\/(?:0|[1-9][0-9]{0,3})|images\/[a-f0-9]{64})$/.exec(
        url.pathname,
      );
    if (!match || Number(match[1]) > 2147483647) return null;
    const revision = url.searchParams.get("revision");
    if (
      !revision ||
      !(match[2].startsWith("pages/") ? comicRevision : digest).test(revision)
    )
      return null;
    const query = new URLSearchParams({ revision }).toString();
    // Enforce canonical encoded revision and plain, unique parameter names.
    // Auth aliases are recognized only to let platforms strip them, never sent.
    const seen = new Set<string>();
    for (const part of url.search.slice(1).split("&")) {
      const separator = part.indexOf("=");
      if (separator < 1) return null;
      const key = part.slice(0, separator);
      if (
        seen.has(key) ||
        (key === "revision"
          ? part !== query
          : !allowPlatformAuth || !platformAuth.includes(key))
      )
        return null;
      seen.add(key);
    }
    if (!seen.has("revision")) return null;
    return {
      kind: "original-image",
      url: `${url.pathname}?${query}`,
      origin: base.origin,
      item: Number(match[1]),
      variant: match[2],
      revision,
    };
  } catch {
    return null;
  }
}

/** Invalid attempts at this lane must not fall through to an ordinary/native
 * image request. This deliberately includes foreign origins and encoded paths. */
export function isOriginalImageDeliveryCandidate(uri: string): boolean {
  try {
    const path = new URL(uri, "https://delivery.invalid").pathname;
    let decoded = path;
    try {
      decoded = decodeURIComponent(path);
    } catch {
      // The undecodable path is still a candidate if its route prefix is clear.
    }
    return /^\/api\/content\/delivery\/(?:image(?:\/|$)|read\/original-image(?:\/|$))/.test(
      decoded,
    );
  } catch {
    return /\/api\/content\/delivery\/(?:image|read\/original-image)(?:\/|[?#]|$)/.test(
      uri,
    );
  }
}

/** Platform classification only: remove legacy auth aliases before transport.
 * Signed/provider URLs and any other parameters are never accepted. */
export function isManagedOriginalImageDeliveryUrl(
  uri: string,
  backend: string,
): boolean {
  return originalImageDeliveryTargetFor(uri, backend, true) !== null;
}

/** Distinct from optimized page-image-v1 and cover-v1. Account/backend binding
 * belongs to the existing media cache scope, not credentials in this identity. */
export function createOriginalImageDescriptor(
  uri: string,
  backend: string,
): string | null {
  const target = originalImageDeliveryTargetFor(uri, backend, true);
  return target
    ? JSON.stringify([
        "original-image-v1",
        target.item,
        target.variant,
        target.revision,
      ])
    : null;
}

/** Only safe logical paths actually referenced by this representation can carry
 * hints. Invalid/additional hints are ignored, leaving ordinary raw display in
 * charge. No URL is inferred when a hint is absent or malformed. */
export function projectOriginalImageDeliveryUrls(
  input: unknown,
  options: {
    kind: "epub" | "comic";
    revision: unknown;
    referencedPaths: readonly string[];
  },
): Record<string, string> | undefined {
  if (
    !input ||
    typeof input !== "object" ||
    Array.isArray(input) ||
    typeof options.revision !== "string" ||
    !(options.kind === "epub" ? digest : comicRevision).test(options.revision)
  )
    return undefined;
  const raw = input as Record<string, unknown>;
  const projected: Array<[string, string]> = [];
  for (const path of new Set(options.referencedPaths)) {
    if (
      !path ||
      path.length > 2048 ||
      /[:\\?#%\u0000-\u001f\u007f]/.test(path) ||
      path.split("/").some((part) => !part || part === "." || part === "..") ||
      !Object.hasOwn(raw, path)
    )
      continue;
    const uri = raw[path];
    if (typeof uri !== "string" || !uri.startsWith("/")) continue;
    const target = originalImageDeliveryTargetFor(
      uri,
      "https://delivery.invalid",
    );
    if (
      !target ||
      uri !== target.url ||
      target.revision !== options.revision ||
      (options.kind === "comic"
        ? target.variant !== path
        : !target.variant.startsWith("images/"))
    )
      continue;
    projected.push([path, uri]);
  }
  return projected.length ? Object.fromEntries(projected) : undefined;
}
