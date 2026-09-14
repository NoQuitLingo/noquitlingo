import {
  parsePdfReaderSession,
  type PdfReaderSession,
} from "@lumoralingo/shared/pdf-reader";

let session: PdfReaderSession | null = null;
let active = false;
const listeners = new Set<() => void>();

export function readNativePdfBootstrap():
  | {
      session: PdfReaderSession;
      accessToken: string;
      colorScheme?: "light" | "dark";
    }
  | "browser"
  | null {
  if (typeof window.ReactNativeWebView?.postMessage !== "function")
    return "browser";
  const value = window.__lumoraNativePdfBootstrap;
  delete window.__lumoraNativePdfBootstrap;
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const match = /^\/mobile-pdf\/([^/]+)\/?$/.exec(window.location.pathname);
  if (!match) return null;
  try {
    const parsed = parsePdfReaderSession(
      row.session,
      `pdf:${decodeURIComponent(match[1])}:0`,
    );
    if (
      !parsed ||
      parsed.displayUntil <= Date.now() ||
      parsed.displayUntil > Date.now() + 86_400_000 ||
      typeof row.accessToken !== "string" ||
      !row.accessToken.trim() ||
      row.accessToken.length > 32_768
    )
      return null;
    return {
      session: parsed,
      accessToken: row.accessToken,
      colorScheme:
        row.colorScheme === "light" || row.colorScheme === "dark"
          ? row.colorScheme
          : undefined,
    };
  } catch {
    return null;
  }
}

export function activateNativePdfSession(value: PdfReaderSession): void {
  // A WebView instance never adopts a second native lifetime, even A -> B -> A.
  if (session) throw new Error("Native PDF session already initialized");
  session = value;
  active = true;
}

/** Retain the retired backend identity so URL resolution cannot fall through to
 * some other browser account while a cancelled callback is unwinding. */
export const getNativePdfSession = () => session;
export const isNativePdfSessionActive = () =>
  Boolean(active && session && Date.now() < session.displayUntil);
export function retireNativePdfSession() {
  active = false;
  listeners.forEach((listener) => listener());
}
export function subscribeNativePdfSession(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
