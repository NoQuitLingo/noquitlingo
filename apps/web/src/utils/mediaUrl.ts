import { projectOriginalImageDeliveryUrls } from "@noquitlingo/shared/client-cache";
export { isOriginalImageDeliveryCandidate as isOriginalImageDeliverySource } from "@noquitlingo/shared/client-cache";
import { resolveApiUrl } from "./backendEndpoint";
import { getNativePdfSession } from "../lib/nativePdfSession";
import { getDesktopLocalAuthRuntime } from "./desktopLocalAuthRuntime";

type AccessTokenFallbackMode = "auto" | "never" | "always";

interface ResolveBackendResourceOptions {
  accessTokenFallback?: AccessTokenFallbackMode;
}

interface BuildContentAssetOptions extends ResolveBackendResourceOptions {
  documentRevision?: string | null;
}

const ACCESS_TOKEN_STORAGE_KEY = "access_token";
const DESKTOP_LOCAL_PROFILE_STORAGE_KEY =
  "noquitlingo:desktop-local-profile-id";
const LOCAL_PROFILE_QUERY_PARAM = "local_profile_id";

type LocalProfileLike = {
  localProfileId?: string | null;
} | null;

const isDataOrBlobUrl = (value: string): boolean =>
  /^(data:|blob:)/i.test(value);

const isAbsoluteUrl = (value: string): boolean =>
  /^[a-z][a-z\d+.-]*:\/\//i.test(value);

const getStoredAccessToken = (): string => {
  if (getDesktopLocalAuthRuntime() !== undefined) return "";
  if (getNativePdfSession()) return ""; // PDF.js receives the host token as a header.
  const storageCandidate =
    typeof window !== "undefined"
      ? window.localStorage
      : typeof globalThis !== "undefined" && "localStorage" in globalThis
        ? (globalThis.localStorage as Storage)
        : undefined;
  if (!storageCandidate) {
    return "";
  }
  try {
    return storageCandidate.getItem(ACCESS_TOKEN_STORAGE_KEY)?.trim() || "";
  } catch {
    return "";
  }
};

const getStorageCandidate = (): Storage | undefined => {
  return typeof window !== "undefined"
    ? window.localStorage
    : typeof globalThis !== "undefined" && "localStorage" in globalThis
      ? (globalThis.localStorage as Storage)
      : undefined;
};

export const rememberDesktopLocalProfileForResourceUrls = (
  profile: LocalProfileLike,
): void => {
  const storageCandidate = getStorageCandidate();
  if (!storageCandidate) {
    return;
  }

  const localProfileId = profile?.localProfileId?.trim() || "";
  try {
    if (localProfileId) {
      storageCandidate.setItem(
        DESKTOP_LOCAL_PROFILE_STORAGE_KEY,
        localProfileId,
      );
    } else {
      storageCandidate.removeItem(DESKTOP_LOCAL_PROFILE_STORAGE_KEY);
    }
  } catch {
    // Resource URLs can still work through normal token/cookie auth.
  }
};

const getStoredDesktopLocalProfileId = (): string => {
  const localRuntime = getDesktopLocalAuthRuntime();
  if (localRuntime !== undefined) return localRuntime?.profileId ?? "";
  if (getNativePdfSession()) return "";
  const storageCandidate = getStorageCandidate();
  if (!storageCandidate) {
    return "";
  }
  try {
    return (
      storageCandidate.getItem(DESKTOP_LOCAL_PROFILE_STORAGE_KEY)?.trim() || ""
    );
  } catch {
    return "";
  }
};

const normalizeBase64Payload = (payload: string): string => {
  const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
  const remainder = normalized.length % 4;
  if (remainder === 0) {
    return normalized;
  }
  return `${normalized}${"=".repeat(4 - remainder)}`;
};

const inferBase64ImageMime = (base64: string): string => {
  if (base64.startsWith("iVBORw0KGgo")) return "image/png";
  if (base64.startsWith("/9j/")) return "image/jpeg";
  if (base64.startsWith("R0lGOD")) return "image/gif";
  if (base64.startsWith("UklGR")) return "image/webp";
  if (base64.startsWith("PHN2Zy")) return "image/svg+xml";
  return "image/jpeg";
};

const toBase64DataUrl = (value: string): string | undefined => {
  const compact = value.replace(/\s+/g, "");
  if (!compact) {
    return undefined;
  }

  if (/^data:/i.test(compact)) {
    const commaIndex = compact.indexOf(",");
    if (commaIndex <= 0) {
      return compact;
    }
    const header = compact.slice(0, commaIndex + 1);
    const payload = compact.slice(commaIndex + 1);
    if (/;base64,$/i.test(header) && payload) {
      return `${header}${normalizeBase64Payload(payload)}`;
    }
    return compact;
  }

  if (/^image\/[\w.+-]+;base64,/i.test(compact)) {
    const commaIndex = compact.indexOf(",");
    const header = compact.slice(0, commaIndex + 1);
    const payload = compact.slice(commaIndex + 1);
    if (!payload) {
      return undefined;
    }
    return `data:${header}${normalizeBase64Payload(payload)}`;
  }

  const rawPayload = compact.replace(/^base64[:,]?/i, "");
  if (rawPayload.length < 16) {
    return undefined;
  }
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(rawPayload)) {
    return undefined;
  }

  const normalized = normalizeBase64Payload(rawPayload);
  return `data:${inferBase64ImageMime(normalized)};base64,${normalized}`;
};

const shouldAppendAssetToken = (
  pathName: string,
  mode: AccessTokenFallbackMode,
): boolean => {
  if (mode === "never") {
    return false;
  }
  if (mode === "always") {
    return true;
  }
  return (
    pathName.endsWith("/api/content/asset") ||
    /\/api\/content\/audiobook\/(?:books\/[^/]+|[^/]+)\/cover$/.test(
      pathName,
    ) ||
    /^\/api\/podcast\/episode\/\d+\/download$/.test(pathName) ||
    /^\/api\/podcast-review\/assets\/\d+$/.test(pathName)
  );
};

const appendAssetAuthFallbacksIfNeeded = (
  url: string,
  mode: AccessTokenFallbackMode,
): string => {
  try {
    const parsed = new URL(url);
    const localRuntime = getDesktopLocalAuthRuntime();
    if (localRuntime && parsed.origin !== localRuntime.backendBaseUrl)
      return url;
    if (!shouldAppendAssetToken(parsed.pathname, mode)) {
      return url;
    }
    const token = getStoredAccessToken();
    const hasExplicitToken =
      parsed.searchParams.has("token") ||
      parsed.searchParams.has("access_token") ||
      parsed.searchParams.has("media_token");
    if (token && hasExplicitToken) {
      // Keep the explicit token that the caller/server already supplied.
    } else if (token) {
      parsed.searchParams.set("token", token);
    }

    const localProfileId = getStoredDesktopLocalProfileId();
    if (localProfileId && !parsed.searchParams.has(LOCAL_PROFILE_QUERY_PARAM)) {
      parsed.searchParams.set(LOCAL_PROFILE_QUERY_PARAM, localProfileId);
    }
    return parsed.toString();
  } catch {
    return url;
  }
};

export const resolveBackendResourceUrl = (
  value: string,
  options: ResolveBackendResourceOptions = {},
): string => {
  const trimmed = value.trim();
  if (!trimmed || isDataOrBlobUrl(trimmed)) {
    return trimmed;
  }

  const mode = options.accessTokenFallback ?? "auto";
  if (isAbsoluteUrl(trimmed)) {
    return appendAssetAuthFallbacksIfNeeded(trimmed, mode);
  }

  const candidatePath = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  const resolved = resolveApiUrl(candidatePath);
  return appendAssetAuthFallbacksIfNeeded(resolved, mode);
};

export const buildContentAssetUrl = (
  sourceId: string,
  assetPath: string,
  options: BuildContentAssetOptions = {},
): string => {
  const documentRevision = options.documentRevision?.trim();
  const revisionParam = documentRevision
    ? `&document_revision=${encodeURIComponent(documentRevision)}`
    : "";
  const rawPath = `/api/content/asset?source_id=${encodeURIComponent(sourceId)}&path=${encodeURIComponent(assetPath)}${revisionParam}`;
  return resolveBackendResourceUrl(rawPath, {
    accessTokenFallback: options.accessTokenFallback,
  });
};

/** Authenticated transport only. Older servers may ignore the original flag,
 * so the caller must also verify the original revision response header. */
export function comicOriginalPagePath(
  sourceId: string,
  documentRevision: string,
  pageIndex: number,
) {
  return `/api/content/asset?${new URLSearchParams({
    source_id: sourceId,
    path: `pages/${pageIndex}`,
    document_revision: documentRevision,
    original: "true",
  })}`;
}

/** Select only a revision-bound, explicitly advertised original. Old, large,
 * unsupported or malformed hints retain the existing authorized asset route. */
export const buildContentImageUrl = (
  sourceId: string,
  assetPath: string,
  options: BuildContentAssetOptions & {
    kind: "epub" | "comic";
    imageDeliveryUrls?: unknown;
  },
): string => {
  const hints = projectOriginalImageDeliveryUrls(options.imageDeliveryUrls, {
    kind: options.kind,
    revision: options.documentRevision,
    referencedPaths: [assetPath],
  });
  const delivery = hints?.[assetPath];
  return delivery
    ? resolveBackendResourceUrl(delivery, { accessTokenFallback: "never" })
    : buildContentAssetUrl(sourceId, assetPath, options);
};

export const resolveCoverImageUrl = (value: unknown): string | undefined => {
  if (typeof value !== "string") {
    return undefined;
  }
  const trimmed = value.trim();
  if (!trimmed) {
    return undefined;
  }
  if (isDataOrBlobUrl(trimmed)) {
    return trimmed;
  }
  // Absolute-root resource paths can consist entirely of Base64 characters.
  // Resolve them before attempting legacy naked-Base64 normalization. JPEG
  // payloads are the exception because their standard signature starts /9j/.
  if (trimmed.startsWith("/") && !trimmed.startsWith("/9j/")) {
    return resolveBackendResourceUrl(trimmed, {
      accessTokenFallback: "auto",
    });
  }
  const base64Url = toBase64DataUrl(trimmed);
  if (base64Url) {
    return base64Url;
  }
  return resolveBackendResourceUrl(trimmed, { accessTokenFallback: "auto" });
};
