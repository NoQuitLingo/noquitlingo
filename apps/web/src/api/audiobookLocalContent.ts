import {
  getDesktopRuntimeInfo,
  isDesktopRuntime,
} from "../utils/desktopBridge";
import { getAuthBaseUrl } from "./auth";

const LOCAL_CONTENT_REQUEST_TIMEOUT_MS = 1_500;
const ABSOLUTE_URL_PATTERN = /^[a-z][a-z\d+.-]*:\/\//i;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeUrlOrigin(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  try {
    return new URL(value.trim()).origin;
  } catch {
    return null;
  }
}

function normalizeLoopbackBaseUrl(value: unknown): string | null {
  const origin = normalizeUrlOrigin(value);
  if (!origin) {
    return null;
  }

  const parsed = new URL(origin);
  const hostname = parsed.hostname.toLowerCase();
  const isLoopbackHost =
    hostname === "localhost" ||
    hostname === "127.0.0.1" ||
    hostname === "::1" ||
    hostname === "[::1]";
  return parsed.protocol === "http:" && isLoopbackHost ? origin : null;
}

interface DesktopLocalContentPlane {
  baseUrl: string;
  sharesActiveBackend: boolean;
  allowLocalProbe: boolean;
}

async function getDesktopLocalContentPlane(): Promise<DesktopLocalContentPlane | null> {
  if (!isDesktopRuntime()) {
    return null;
  }

  try {
    const runtimeInfo = await getDesktopRuntimeInfo();
    if (!runtimeInfo || runtimeInfo.backendMode === "off") {
      return null;
    }

    const baseUrl =
      normalizeLoopbackBaseUrl(runtimeInfo.localContentBaseUrl) ||
      // Backward compatibility for web updates running in an older Desktop shell.
      normalizeLoopbackBaseUrl(runtimeInfo.backendBaseUrl);
    if (!baseUrl) {
      return null;
    }

    const activeBackendOrigin =
      normalizeUrlOrigin(getAuthBaseUrl()) ||
      normalizeUrlOrigin(runtimeInfo.backendBaseUrl);

    return {
      baseUrl,
      // The active account can override the Desktop shell backend. Compare
      // against the API client's resolved origin first so cloud accounts do
      // not accidentally classify the independent loopback plane as shared.
      sharesActiveBackend: activeBackendOrigin === baseUrl,
      // Connected Desktop starts a loopback service without a local profile.
      // Its private SQL catalog cannot supply books to a credentialless probe,
      // even if this origin is also the selected authenticated backend.
      allowLocalProbe:
        runtimeInfo.backendMode === "external" ||
        runtimeInfo.desktopRuntimeMode === "local-only",
    };
  } catch {
    return null;
  }
}

export async function desktopLocalAudiobookSharesActiveBackend(): Promise<boolean> {
  return Boolean((await getDesktopLocalContentPlane())?.sharesActiveBackend);
}

function resolveLocalResourceUrl(value: unknown, baseUrl: string): unknown {
  if (typeof value !== "string") {
    return value;
  }

  const trimmed = value.trim();
  if (
    !trimmed ||
    ABSOLUTE_URL_PATTERN.test(trimmed) ||
    /^(data:|blob:)/i.test(trimmed)
  ) {
    return trimmed;
  }

  try {
    return new URL(trimmed, `${baseUrl}/`).toString();
  } catch {
    return value;
  }
}

function localizeResourceFields(
  record: JsonRecord,
  baseUrl: string,
): JsonRecord {
  const localized = { ...record };
  for (const key of [
    "audio_url",
    "cover_image_url",
    "cover_url",
    "thumbnail_url",
  ]) {
    if (key in localized) {
      localized[key] = resolveLocalResourceUrl(localized[key], baseUrl);
    }
  }
  return localized;
}

function localizeBundle<T>(payload: T, baseUrl: string): T {
  if (!isRecord(payload)) {
    return payload;
  }

  const localized = localizeResourceFields(payload, baseUrl);
  if (isRecord(localized.metadata)) {
    localized.metadata = localizeResourceFields(localized.metadata, baseUrl);
  }
  return localized as T;
}

function localizeCatalog<T>(payload: T, baseUrl: string): T {
  if (!Array.isArray(payload)) {
    return payload;
  }

  return payload.map((item) =>
    isRecord(item) ? localizeResourceFields(item, baseUrl) : item,
  ) as T;
}

async function tryGetDesktopLocalJson<T>(
  path: string,
  options: RequestInit = {},
): Promise<{
  payload: T;
  baseUrl: string;
  sharesActiveBackend: boolean;
} | null> {
  const contentPlane = await getDesktopLocalContentPlane();
  if (!contentPlane?.allowLocalProbe) {
    return null;
  }
  const { baseUrl } = contentPlane;

  const controller = new AbortController();
  const callerSignal = options.signal;
  const abortFromCaller = () => controller.abort(callerSignal?.reason);
  if (callerSignal?.aborted) {
    controller.abort(callerSignal.reason);
  } else {
    callerSignal?.addEventListener("abort", abortFromCaller, { once: true });
  }
  const timeoutId = globalThis.setTimeout(
    () => controller.abort("desktop-local-content-timeout"),
    LOCAL_CONTENT_REQUEST_TIMEOUT_MS,
  );

  const headers = new Headers(options.headers);
  if (!headers.has("Accept")) {
    headers.set("Accept", "application/json");
  }

  try {
    const requestUrl = new URL(path, `${baseUrl}/`);
    const isAudiobookEndpoint =
      requestUrl.pathname === "/api/content/audiobook" ||
      requestUrl.pathname.startsWith("/api/content/audiobook/");
    if (requestUrl.origin !== baseUrl || !isAudiobookEndpoint) {
      return null;
    }

    const response = await fetch(requestUrl.toString(), {
      ...options,
      cache: "no-store",
      credentials: "omit",
      headers,
      signal: controller.signal,
    });
    if (!response.ok) {
      return null;
    }

    return {
      payload: (await response.json()) as T,
      baseUrl,
      sharesActiveBackend: contentPlane.sharesActiveBackend,
    };
  } catch (error) {
    if (callerSignal?.aborted) {
      throw error;
    }
    return null;
  } finally {
    globalThis.clearTimeout(timeoutId);
    callerSignal?.removeEventListener("abort", abortFromCaller);
  }
}

export async function tryGetDesktopLocalAudiobookBundle<T = unknown>(
  path: string,
  options?: RequestInit,
): Promise<T | null> {
  const result = await tryGetDesktopLocalJson<T>(path, options);
  return result ? localizeBundle(result.payload, result.baseUrl) : null;
}

export async function tryGetDesktopLocalAudiobookCatalog<T = unknown>(
  path: string,
  options?: RequestInit,
): Promise<T | null> {
  const result = await tryGetDesktopLocalJson<T>(path, options);
  return result ? localizeCatalog(result.payload, result.baseUrl) : null;
}

export async function tryGetDesktopLocalAudiobookCatalogSnapshot<T = unknown>(
  path: string,
  options?: RequestInit,
): Promise<{ catalog: T; sharesActiveBackend: boolean } | null> {
  const result = await tryGetDesktopLocalJson<T>(path, options);
  return result
    ? {
        catalog: localizeCatalog(result.payload, result.baseUrl),
        sharesActiveBackend: result.sharesActiveBackend,
      }
    : null;
}
