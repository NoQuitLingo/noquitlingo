import { authService, subscribeApiMutations } from "@lumoralingo/api";
import {
  unwrapPdfReaderMessage,
  wrapPdfReaderMessage,
} from "@lumoralingo/shared";
import { getWebClientCache } from "./webClientCache";
import {
  activateNativePdfSession,
  getNativePdfSession,
  isNativePdfSessionActive,
  readNativePdfBootstrap,
  retireNativePdfSession,
} from "./nativePdfSession";

const credentials = new Map<string, string>();
let retireRuntime: (() => void) | undefined;

export function initializeNativePdfRuntime(): "browser" | "native" | "invalid" {
  const bootstrap = readNativePdfBootstrap();
  if (bootstrap === "browser") return "browser";
  if (!bootstrap) return "invalid";
  const { session, accessToken } = bootstrap;
  activateNativePdfSession(session);
  credentials.set("access_token", accessToken);
  authService.setStorage({
    getItem: (key) => credentials.get(key) ?? null,
    setItem: (key, value) => {
      credentials.set(key, value);
    },
    removeItem: (key) => {
      credentials.delete(key);
    },
  });
  authService.setTokenRefreshOwner("host");
  authService.setBaseUrl(session.baseUrl);
  authService.setSessionScope(session.scope);
  const cache = getWebClientCache();
  cache.setScope(session.scope);
  // Successful scoped HTTP mutations are authoritative; viewport PAGE_CHANGED
  // messages are not proof that a progress write succeeded.
  const unsubscribeMutations = subscribeApiMutations((event) => {
    if (event.scope !== session.scope || !isNativePdfSessionActive()) return;
    const operation =
      (event.method === "PUT" && event.path === "/api/content/progress") ||
      (event.method === "POST" && event.path === "/api/content/progress/sync")
        ? "progress"
        : event.method === "POST" &&
            /^\/api\/content\/ocr\/(?:scan|jobs)$/.test(event.path)
          ? "ocr"
          : null;
    if (!operation) return;
    try {
      window.ReactNativeWebView?.postMessage(
        wrapPdfReaderMessage(session, {
          type: "PDF_CONTENT_CHANGED",
          sourceId: session.sourceId,
          operation,
        }),
      );
    } catch {
      /* A retired native transport must not fail an accepted mutation. */
    }
  });
  let retired = false;
  const retire = () => {
    if (retired) return;
    retired = true;
    credentials.clear();
    unsubscribeMutations();
    authService.setSessionScope(null);
    cache.setScope(null);
    retireNativePdfSession();
    window.clearTimeout(timer);
    window.removeEventListener("message", handleMessage);
    window.removeEventListener("pagehide", retire);
  };
  const handleMessage = (event: MessageEvent) => {
    const message = unwrapPdfReaderMessage(event.data, session) as {
      type?: unknown;
    } | null;
    if (message?.type === "RETIRE") retire();
  };
  const timer = window.setTimeout(
    retire,
    Math.max(0, session.displayUntil - Date.now()),
  );
  window.addEventListener("message", handleMessage);
  window.addEventListener("pagehide", retire);
  retireRuntime = retire;
  return "native";
}

export function applyNativePdfAuthToken(accessToken: string | null): void {
  if (!getNativePdfSession() || !isNativePdfSessionActive()) return;
  if (!accessToken) {
    retireRuntime?.();
    return;
  }
  // No cookies, refresh token, invented expiry, or browser account registry writes.
  credentials.set("access_token", accessToken);
}
