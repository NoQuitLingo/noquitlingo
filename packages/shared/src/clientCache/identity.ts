import type { CacheParameters, CacheResource } from "./types";

const secretParameter =
  /^(?:access[_-]?token|refresh[_-]?token|token|authorization|password|signature|sig|x-amz-.+|x-goog-.+)$/i;

/** A backend's deployment path is part of its identity; do not collapse to origin. */
export function createCacheScope(backend: string, accountId: string): string {
  const url = new URL(backend);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !accountId.trim()
  ) {
    throw new Error("Invalid cache scope");
  }
  const base = url.origin + url.pathname.replace(/\/+$/, "");
  return JSON.stringify([base, accountId]);
}

function canonical(value: CacheParameters): string {
  if (value === null || typeof value === "boolean")
    return JSON.stringify(value);
  if (typeof value === "string") {
    // URL-bearing resource identities must be projected to stable descriptors.
    if (/^(?:https?:|data:|blob:)/i.test(value)) {
      throw new Error("Use a resource identity, not a URL, in a cache key");
    }
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error("Invalid cache parameter");
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (
    typeof value !== "object" ||
    Object.getPrototypeOf(value) !== Object.prototype
  ) {
    throw new Error("Cache parameters must be JSON values");
  }
  return `{${Object.entries(value)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, item]) => {
      if (secretParameter.test(key)) throw new Error("Secret cache parameter");
      return `${JSON.stringify(key)}:${canonical(item)}`;
    })
    .join(",")}}`;
}

export function createCacheKey(
  resource: Pick<
    CacheResource<unknown>,
    "domain" | "representation" | "id" | "parameters" | "page"
  >,
): string {
  if (!resource.id || !resource.representation)
    throw new Error("Invalid cache resource");
  if (
    resource.page &&
    (!Number.isSafeInteger(resource.page.index) ||
      resource.page.index < 0 ||
      (resource.page.revision !== undefined &&
        (!Number.isSafeInteger(resource.page.revision) ||
          resource.page.revision < 1 ||
          resource.page.index === 0)))
  )
    throw new Error("Invalid cache page");
  const key = canonical([
    resource.domain,
    resource.representation,
    resource.id,
    resource.parameters ?? null,
    ...(resource.page
      ? [resource.page.index, resource.page.revision ?? null]
      : []),
  ]);
  if (key.length > 4096) throw new Error("Cache key exceeds its budget");
  return key;
}

/** Count without allocating encoded bytes or requiring a global TextEncoder. */
export function utf8ByteLength(value: string): number {
  // Most persisted JSON is ASCII. Native scanning avoids a Hermes string
  // iterator (and a temporary string) for every character during restoration.
  if (!/[^\x00-\x7f]/.test(value)) return value.length;
  let bytes = 0;
  for (let index = 0; index < value.length; index++) {
    const code = value.charCodeAt(index);
    if (code <= 0x7f) bytes++;
    else if (code <= 0x7ff) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index++;
      } else bytes += 3;
    } else bytes += 3;
  }
  return bytes;
}
