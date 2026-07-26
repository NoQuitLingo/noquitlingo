import {
  getDesktopRuntimeInfo,
  isDesktopRuntime,
} from "../utils/desktopBridge";

const LOCAL_CONTENT_REQUEST_TIMEOUT_MS = 1_500;
const ABSOLUTE_URL_PATTERN = /^[a-z][a-z\d+.-]*:\/\//i;

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function normalizeLoopbackBaseUrl(value: unknown): string | null {
  if (typeof value !== "string" || !value.trim()) {
    return null;
  }

  try {
    const parsed = new URL(value.trim());
    const hostname = parsed.hostname.toLowerCase();
    const isLoopbackHost =
      hostname === "localhost" ||
      hostname === "127.0.0.1" ||
      hostname === "::1" ||
      hostname === "[::1]";
    if (parsed.protocol !== "http:" || !isLoopbackHost) {
      return null;
    }
    return parsed.origin;
  } catch {
    return null;
  }
}

async function getDesktopLocalContentBaseUrl(): Promise<string | null> {
  if (!isDesktopRuntime()) {
    return null;
  }

  try {
    const runtimeInfo = await getDesktopRuntimeInfo();
    if (!runtimeInfo) {
      return null;
    }

    return (
      normalizeLoopbackBaseUrl(runtimeInfo.localContentBaseUrl) ||
      // Backward compatibility for web updates running in an older Desktop shell.
      normalizeLoopbackBaseUrl(runtimeInfo.backendBaseUrl)
    );
  } catch {
    return null;
  }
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
): Promise<{ payload: T; baseUrl: string } | null> {
  const baseUrl = await getDesktopLocalContentBaseUrl();
  if (!baseUrl) {
    return null;
  }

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
