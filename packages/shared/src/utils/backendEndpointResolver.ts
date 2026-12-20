export interface BackendResolver {
  backendOrigin: string;
  resolveApiUrl: (path: string) => string;
  resolveWsUrl: (path: string) => string;
  isSameOriginBackend: (currentOrigin?: string) => boolean;
}

export type BackendOriginInputResult =
  { ok: true; origin: string } | { ok: false; reason: "empty" | "invalid" };

function ensureLeadingSlash(path: string): string {
  if (!path) {
    return "/";
  }
  return path.startsWith("/") ? path : `/${path}`;
}

function isAbsoluteHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

function isAbsoluteWsUrl(value: string): boolean {
  return /^wss?:\/\//i.test(value);
}

function toWebSocketOrigin(httpOrigin: string): string {
  // The HTTP base is already normalized. Keep its deployment prefix.
  return httpOrigin.replace(/^http/, "ws");
}

/** Normalize a trusted deployment base, including any existing mount path.
 * New server selections still require a bare origin via validateBackendOriginInput. */
export function normalizeBackendOrigin(input: string): string {
  const trimmedInput = input.trim();
  if (!trimmedInput) {
    throw new Error("Backend origin must not be empty");
  }

  const url = new URL(trimmedInput);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Backend origin must use http or https protocol");
  }

  if (url.username || url.password || url.search || url.hash) {
    throw new Error("Invalid backend deployment URL");
  }

  return url.origin + url.pathname.replace(/\/+$/, "");
}

/**
 * Validates user-entered backend settings without silently discarding a path,
 * query, credentials, or fragment. Runtime callers that already own a trusted
 * URL should continue to use normalizeBackendOrigin directly.
 */
export function validateBackendOriginInput(
  input: string,
): BackendOriginInputResult {
  const trimmedInput = input.trim();
  if (!trimmedInput) {
    return { ok: false, reason: "empty" };
  }

  try {
    const url = new URL(trimmedInput);
    if (
      (url.pathname && url.pathname !== "/") ||
      url.search ||
      url.hash ||
      url.username ||
      url.password
    ) {
      return { ok: false, reason: "invalid" };
    }

    return { ok: true, origin: normalizeBackendOrigin(trimmedInput) };
  } catch {
    return { ok: false, reason: "invalid" };
  }
}

export function createBackendResolver(inputOrigin: string): BackendResolver {
  const backendOrigin = normalizeBackendOrigin(inputOrigin);
  const wsOrigin = toWebSocketOrigin(backendOrigin);

  return {
    backendOrigin,
    resolveApiUrl: (path: string) => {
      const normalizedPath = path.trim();
      if (isAbsoluteHttpUrl(normalizedPath)) {
        return normalizedPath;
      }
      return `${backendOrigin}${ensureLeadingSlash(normalizedPath)}`;
    },
    resolveWsUrl: (path: string) => {
      const normalizedPath = path.trim();
      if (isAbsoluteWsUrl(normalizedPath)) {
        return normalizedPath;
      }

      if (isAbsoluteHttpUrl(normalizedPath)) {
        const parsed = new URL(normalizedPath);
        parsed.protocol = parsed.protocol === "https:" ? "wss:" : "ws:";
        return parsed.toString();
      }

      return `${wsOrigin}${ensureLeadingSlash(normalizedPath)}`;
    },
    isSameOriginBackend: (currentOrigin?: string) => {
      const runtimeOrigin =
        currentOrigin ??
        (typeof window !== "undefined" ? window.location.origin : "");

      if (!runtimeOrigin) {
        return false;
      }

      try {
        return normalizeBackendOrigin(runtimeOrigin) === backendOrigin;
      } catch {
        return false;
      }
    },
  };
}
