import { authService } from "@lumoralingo/api";

type CachedAuthorizationHeader = {
  value: string;
  expiresAtMs: number | null;
};

const TOKEN_EXPIRY_BUFFER_MS = 60_000;

let cachedAuthorizationHeader: CachedAuthorizationHeader | undefined;
let warmPromise: Promise<string | null> | null = null;
let cacheGeneration = 0;

const parseJwtExpiryMs = (token: string): number | null => {
  const payload = token.split(".")[1];
  if (!payload) return null;

  try {
    const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
    const padded = normalized.padEnd(
      normalized.length + ((4 - (normalized.length % 4)) % 4),
      "=",
    );
    const decoded = globalThis.atob(padded);
    const parsed = JSON.parse(decoded) as { exp?: unknown };
    return typeof parsed.exp === "number" ? parsed.exp * 1000 : null;
  } catch {
    return null;
  }
};

const buildAuthorizationHeader = (
  token: string | null | undefined,
): CachedAuthorizationHeader | null => {
  const trimmed = token?.trim();
  return trimmed
    ? { value: `Bearer ${trimmed}`, expiresAtMs: parseJwtExpiryMs(trimmed) }
    : null;
};

const isFresh = (header: CachedAuthorizationHeader | undefined) => {
  if (!header) return false;
  if (header.expiresAtMs === null) return true;
  return Date.now() < header.expiresAtMs - TOKEN_EXPIRY_BUFFER_MS;
};

const readFreshAuthorizationHeader = async () => {
  let token = await authService.getAccessToken();

  const canCheckExpiry = typeof authService.isTokenExpired === "function";
  const isExpired = canCheckExpiry ? await authService.isTokenExpired() : false;

  if (token && isExpired) {
    try {
      if (typeof authService.refreshAccessToken === "function") {
        await authService.refreshAccessToken();
        token = await authService.getAccessToken();
      }
    } catch {
      token = null;
    }
  }

  return buildAuthorizationHeader(token);
};

export function invalidateAuthenticatedSseHeader() {
  cacheGeneration += 1;
  cachedAuthorizationHeader = undefined;
  warmPromise = null;
}

export function primeAuthenticatedSseHeaderFromToken(
  token: string | null | undefined,
) {
  const header = buildAuthorizationHeader(token);
  if (!header) {
    invalidateAuthenticatedSseHeader();
    return;
  }

  if (!isFresh(header)) {
    invalidateAuthenticatedSseHeader();
    void warmAuthenticatedSseHeader();
    return;
  }

  cacheGeneration += 1;
  cachedAuthorizationHeader = header;
  warmPromise = null;
}

export function getCachedAuthenticatedSseHeader(): string | null {
  if (isFresh(cachedAuthorizationHeader)) {
    return cachedAuthorizationHeader.value;
  }

  if (cachedAuthorizationHeader) {
    invalidateAuthenticatedSseHeader();
  }

  return null;
}

export function warmAuthenticatedSseHeader(options?: {
  force?: boolean;
}): Promise<string | null> {
  if (options?.force) {
    invalidateAuthenticatedSseHeader();
  }

  const cachedHeader = getCachedAuthenticatedSseHeader();
  if (cachedHeader) {
    return Promise.resolve(cachedHeader);
  }

  if (warmPromise) {
    return warmPromise;
  }

  const generation = cacheGeneration;
  warmPromise = readFreshAuthorizationHeader()
    .then((header) => {
      if (generation === cacheGeneration && header) {
        cachedAuthorizationHeader = header;
      }
      return header?.value || null;
    })
    .catch(() => null)
    .finally(() => {
      if (generation === cacheGeneration) {
        warmPromise = null;
      }
    });

  return warmPromise;
}

export function resolveAuthenticatedSseHeader(): Promise<string | null> {
  return warmAuthenticatedSseHeader();
}
