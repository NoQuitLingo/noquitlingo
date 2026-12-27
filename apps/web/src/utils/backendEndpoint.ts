import {
  createBackendResolver,
  normalizeBackendOrigin,
} from "@noquitlingo/shared/accounts";
import { getActiveAccountBackendOrigin } from "../auth/accountProfiles";
import { getRuntimeOrigin } from "./runtimeOrigin";
import { getNativePdfSession } from "../lib/nativePdfSession";
import { AuthRuntimeChangedError } from "@noquitlingo/api";
import { getDesktopLocalAuthRuntime } from "./desktopLocalAuthRuntime";

const USER_SETTINGS_STORAGE_KEY = "user_settings";

interface BackendOverrideSettingsLike {
  backendOverrideEnabled?: boolean;
  backendBaseUrl?: string;
}

function readBackendSettings(
  storage?: Pick<Storage, "getItem">,
): BackendOverrideSettingsLike | null {
  const resolvedStorage =
    storage ??
    (typeof window !== "undefined" ? window.localStorage : undefined);
  if (!resolvedStorage) {
    return null;
  }

  try {
    const raw = resolvedStorage.getItem(USER_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return null;
    }
    return JSON.parse(raw) as BackendOverrideSettingsLike;
  } catch {
    return null;
  }
}

export function resolveBackendOrigin(
  storage?: Pick<Storage, "getItem">,
): string {
  const nativeSession = getNativePdfSession();
  if (!storage && nativeSession) return nativeSession.baseUrl;
  const localRuntime = getDesktopLocalAuthRuntime();
  if (localRuntime === null) throw new AuthRuntimeChangedError();
  if (localRuntime) return localRuntime.backendBaseUrl;
  const defaultOrigin = getRuntimeOrigin();

  const storageWithGet =
    storage ??
    (typeof window !== "undefined" ? window.localStorage : undefined);

  const activeAccountOrigin = storageWithGet
    ? getActiveAccountBackendOrigin(
        storageWithGet as Pick<Storage, "getItem" | "setItem" | "removeItem">,
      )
    : "";

  if (activeAccountOrigin) {
    try {
      return normalizeBackendOrigin(activeAccountOrigin);
    } catch {
      return normalizeBackendOrigin(defaultOrigin);
    }
  }

  const settings = readBackendSettings(storage);
  if (!settings?.backendOverrideEnabled) {
    return normalizeBackendOrigin(defaultOrigin);
  }

  const rawOverrideUrl = settings.backendBaseUrl?.trim();
  if (!rawOverrideUrl) {
    return normalizeBackendOrigin(defaultOrigin);
  }

  try {
    return normalizeBackendOrigin(rawOverrideUrl);
  } catch {
    return normalizeBackendOrigin(defaultOrigin);
  }
}

export function resolveApiUrl(
  path: string,
  storage?: Pick<Storage, "getItem">,
): string {
  const nativeSession = getNativePdfSession();
  if (!storage && nativeSession) {
    const normalized = path.trim();
    return /^https?:\/\//i.test(normalized)
      ? normalized
      : `${nativeSession.baseUrl}${normalized.startsWith("/") ? normalized : `/${normalized}`}`;
  }
  const resolver = createBackendResolver(resolveBackendOrigin(storage));
  return resolver.resolveApiUrl(path);
}

export function resolveWsUrl(
  path: string,
  storage?: Pick<Storage, "getItem">,
): string {
  const resolver = createBackendResolver(resolveBackendOrigin(storage));
  return resolver.resolveWsUrl(path);
}

export function appendWsToken(
  wsUrl: string,
  token: string | null | undefined,
): string {
  const trimmedToken = token?.trim();
  if (!trimmedToken) {
    return wsUrl;
  }

  try {
    const parsed = new URL(wsUrl);
    parsed.searchParams.set("token", trimmedToken);
    return parsed.toString();
  } catch {
    return wsUrl;
  }
}

export function resolveAuthedWsUrl(
  path: string,
  token: string | null | undefined,
  storage?: Pick<Storage, "getItem">,
): string {
  return appendWsToken(resolveWsUrl(path, storage), token);
}

export function buildVoiceWsUrl(baseOrigin: string): string {
  const resolver = createBackendResolver(baseOrigin);
  return resolver.resolveWsUrl("/api/voice/conversation/ws");
}
