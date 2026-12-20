import { ApiError, authService, subscribeApiMutations } from "@lumoralingo/api";
import { applyWebTheme } from "../theme/webTheme";
import {
  pdfReaderSessionDeadline,
  unwrapPdfReaderMessage,
  wrapPdfReaderMessage,
} from "@lumoralingo/shared/pdf-reader";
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
let authRequestSerial = 0;
let pendingAuth: {
  id: number;
  promise: Promise<void>;
  resolve: () => void;
  reject: (error: Error) => void;
  timer: ReturnType<typeof setTimeout>;
} | null = null;

function finishAuthRequest(error?: Error) {
  const pending = pendingAuth;
  if (!pending) return;
  pendingAuth = null;
  clearTimeout(pending.timer);
  if (error) pending.reject(error);
  else pending.resolve();
}

/** Only a reconnect or explicit retry may turn a tokenless local reader into
 * a network client. Ordinary reads stay offline until the same host replies. */
export async function reconnectNativePdfSession() {
  if (getNativePdfSession()?.version === 2 && !credentials.get("access_token"))
    await refreshNativePdfAuthentication();
}

/** JSON and PDF.js HTTP requests join one native-owned credential renewal. */
export function refreshNativePdfAuthentication(
  rejectedToken?: string,
): Promise<void> {
  const session = getNativePdfSession();
  if (!session || !isNativePdfSessionActive())
    return Promise.reject(new ApiError(401, "Native PDF session unavailable"));
  const token = credentials.get("access_token");
  // A missing bearer is not successful renewal. Only an explicit call without
  // a rejected token may ask the host to acquire credentials for local-only access.
  if (rejectedToken && !token)
    return Promise.reject(
      new ApiError(503, "Native PDF credentials unavailable"),
    );
  if (rejectedToken && token !== rejectedToken) return Promise.resolve();
  if (pendingAuth) return pendingAuth.promise;
  const id = ++authRequestSerial;
  let resolve!: () => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<void>((done, fail) => {
    resolve = done;
    reject = fail;
  });
  pendingAuth = {
    id,
    promise,
    resolve,
    reject,
    timer: setTimeout(
      () =>
        finishAuthRequest(
          new ApiError(503, "Native PDF authentication timed out"),
        ),
      15_000,
    ),
  };
  try {
    window.ReactNativeWebView!.postMessage(
      wrapPdfReaderMessage(session, {
        type: "PDF_AUTH_REQUIRED",
        sourceId: session.sourceId,
        requestId: id,
      }),
    );
  } catch {
    finishAuthRequest(
      new ApiError(503, "Native PDF authentication unavailable"),
    );
  }
  return promise;
}

export function initializeNativePdfRuntime(): "browser" | "native" | "invalid" {
  const bootstrap = readNativePdfBootstrap();
  if (bootstrap === "browser") return "browser";
  if (!bootstrap) return "invalid";
  const { session, accessToken, colorScheme, nativeSelectionHeader } =
    bootstrap;
  if (colorScheme) applyWebTheme(document.documentElement, colorScheme);
  activateNativePdfSession(session, nativeSelectionHeader);
  if (accessToken !== null) credentials.set("access_token", accessToken);
  authService.setStorage({
    getItem: (key) => credentials.get(key) ?? null,
    setItem: (key, value) => {
      credentials.set(key, value);
    },
    removeItem: (key) => {
      if (key === "access_token") applyNativePdfAuthToken(null);
      else credentials.delete(key);
    },
  });
  authService.setTokenRefreshOwner("host");
  authService.setBaseUrl(session.baseUrl);
  authService.setSessionScope(session.scope);
  const cache = getWebClientCache();
  cache.setScope(session.scope);
  authService.setHostTokenRefreshHandler(refreshNativePdfAuthentication);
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
    finishAuthRequest(new ApiError(401, "Native PDF session retired"));
    credentials.clear();
    unsubscribeMutations();
    authService.setSessionScope(null);
    cache.setScope(null);
    retireNativePdfSession();
    if (timer !== null) window.clearTimeout(timer);
    window.removeEventListener("message", handleMessage);
    window.removeEventListener("pagehide", retire);
  };
  const handleMessage = (event: MessageEvent) => {
    const message = unwrapPdfReaderMessage(event.data, session) as {
      type?: unknown;
      requestId?: unknown;
      accessToken?: unknown;
      status?: unknown;
    } | null;
    if (message?.type === "RETIRE") retire();
    if (
      !isNativePdfSessionActive() ||
      !pendingAuth ||
      message?.requestId !== pendingAuth.id
    )
      return;
    if (
      message.type === "SET_AUTH" &&
      typeof message.accessToken === "string" &&
      message.accessToken.trim() &&
      message.accessToken.length <= 32_768
    ) {
      applyNativePdfAuthToken(message.accessToken);
      finishAuthRequest();
    } else if (
      message.type === "PDF_AUTH_FAILED" &&
      (message.status === 401 || message.status === 503)
    ) {
      finishAuthRequest(
        new ApiError(message.status, "Native PDF authentication unavailable"),
      );
    }
  };
  const deadline = pdfReaderSessionDeadline(session);
  const timer =
    deadline === null
      ? null
      : window.setTimeout(retire, Math.max(0, deadline - Date.now()));
  window.addEventListener("message", handleMessage);
  window.addEventListener("pagehide", retire);
  retireRuntime = retire;
  return "native";
}

export function applyNativePdfAuthToken(accessToken: string | null): void {
  const session = getNativePdfSession();
  if (!session || !isNativePdfSessionActive()) return;
  if (accessToken === null) {
    if (session.version === 1) retireRuntime?.();
    else {
      credentials.clear();
      finishAuthRequest(
        new ApiError(503, "Native PDF credentials unavailable"),
      );
      // Retained local access keeps the same native credential owner. Rebind
      // idempotently; no cookie/client refresh fallback may appear.
      authService.setHostTokenRefreshHandler(refreshNativePdfAuthentication);
    }
    return;
  }
  if (!accessToken.trim() || accessToken.length > 32_768) return;
  // No cookies, refresh token, invented expiry, or browser account registry writes.
  credentials.set("access_token", accessToken);
}
