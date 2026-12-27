import {
  isPdfReaderSessionAdmitted,
  parsePdfReaderSession,
  pdfReaderSessionDeadline,
  type PdfReaderSession,
} from "@noquitlingo/shared/pdf-reader";

let session: PdfReaderSession | null = null;
let active = false;
let nativeSelectionHeader = false;
const listeners = new Set<() => void>();

/** Android's before-content injection can arrive after a cached module starts.
 * Wait only for a missing native bootstrap; never fall back to browser accounts
 * or add a fixed delay when credentials are already present. */
export function waitForNativePdfBootstrap(): Promise<boolean> {
  if (
    typeof window.ReactNativeWebView?.postMessage !== "function" ||
    window.__noQuitLingoNativePdfBootstrap !== undefined
  )
    return Promise.resolve(true);

  return new Promise((resolve) => {
    const finish = (continueBootstrap: boolean) => {
      window.clearInterval(poll);
      window.clearTimeout(deadline);
      window.removeEventListener("pagehide", retire);
      resolve(continueBootstrap);
    };
    const retire = () => finish(false);
    const poll = window.setInterval(() => {
      if (window.__noQuitLingoNativePdfBootstrap !== undefined) finish(true);
    }, 16);
    // An absent host must reach the existing fail-closed native error, not wait
    // forever. Validation and admission remain readNativePdfBootstrap's job.
    const deadline = window.setTimeout(() => finish(true), 1_500);
    window.addEventListener("pagehide", retire, { once: true });
  });
}

export function readNativePdfBootstrap():
  | {
      session: PdfReaderSession;
      accessToken: string | null;
      colorScheme?: "light" | "dark";
      nativeSelectionHeader?: true;
    }
  | "browser"
  | null {
  if (typeof window.ReactNativeWebView?.postMessage !== "function")
    return "browser";
  const value = window.__noQuitLingoNativePdfBootstrap;
  delete window.__noQuitLingoNativePdfBootstrap;
  if (!value || typeof value !== "object") return null;
  const row = value as Record<string, unknown>;
  const match = /^\/mobile-pdf\/([^/]+)\/?$/.exec(window.location.pathname);
  if (!match) return null;
  try {
    const parsed = parsePdfReaderSession(
      row.session,
      `pdf:${decodeURIComponent(match[1])}:0`,
    );
    const now = Date.now();
    if (!parsed || !isPdfReaderSessionAdmitted(parsed, now)) return null;
    const deadline = pdfReaderSessionDeadline(parsed);
    const token = row.accessToken;
    if (
      (deadline !== null && deadline > now + 86_400_000) ||
      (token == null
        ? parsed.version !== 2
        : typeof token !== "string" || !token.trim() || token.length > 32_768)
    )
      return null;
    return {
      session: parsed,
      accessToken: typeof token === "string" ? token : null,
      colorScheme:
        row.colorScheme === "light" || row.colorScheme === "dark"
          ? row.colorScheme
          : undefined,
      ...(row.nativeSelectionHeader === true
        ? { nativeSelectionHeader: true }
        : {}),
    };
  } catch {
    return null;
  }
}

export function activateNativePdfSession(
  value: PdfReaderSession,
  selectionHeader = false,
): void {
  // A WebView instance never adopts a second native lifetime, even A -> B -> A.
  if (session) throw new Error("Native PDF session already initialized");
  session = value;
  nativeSelectionHeader = selectionHeader;
  active = true;
}

/** Retain the retired backend identity so URL resolution cannot fall through to
 * some other browser account while a cancelled callback is unwinding. */
export const getNativePdfSession = () => session;
export const isNativePdfSessionActive = () =>
  Boolean(active && session && isPdfReaderSessionAdmitted(session));
export const hasNativePdfSelectionHeader = () =>
  nativeSelectionHeader && isNativePdfSessionActive();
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
