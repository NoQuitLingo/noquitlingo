import type { App, BrowserWindow } from "electron";

export const DESKTOP_PROTOCOL = "noquitlingo";
export const DESKTOP_PROVIDER_RETURN = `${DESKTOP_PROTOCOL}://auth/complete`;

export function normalizeDeepLinkToAppUrl(
  rawDeepLink: string,
  options: {
    protocol?: string;
    resolveAppUrl: () => string;
  },
): string | null {
  const { resolveAppUrl, protocol = DESKTOP_PROTOCOL } = options;

  let parsed: URL;
  try {
    parsed = new URL(rawDeepLink);
  } catch {
    return null;
  }

  if (
    parsed.protocol !== `${protocol}:` ||
    parsed.username ||
    parsed.password ||
    parsed.port
  ) {
    return null;
  }

  const host = parsed.hostname ? `/${parsed.hostname}` : "";
  const path = `${host}${parsed.pathname}`;
  // Neither malformed desktop callbacks nor mobile receipts are renderer routes.
  if (/^\/+auth\/+(?:complete|provider-return)/i.test(path)) return null;
  const suffix = `${path}${parsed.search}${parsed.hash}`;
  const base = resolveAppUrl().replace(/\/$/, "");
  return `${base}${suffix}`;
}

export function findDeepLinkFromArgs(
  argv: string[],
  protocol = DESKTOP_PROTOCOL,
): string | null {
  for (const arg of argv) {
    if (arg.startsWith(`${protocol}://`)) {
      return arg;
    }
  }
  return null;
}

// Keep the last destination across startup and managed service restarts.
// A provider return can only reveal an existing polling window, never be replayed.
export function createDeepLinkDispatcher(
  canNavigate: () => boolean,
  navigate: (link: string) => void,
) {
  let pending: string | undefined;
  return {
    dispatch(link: string) {
      if (!canNavigate()) {
        if (link !== DESKTOP_PROVIDER_RETURN) pending = link;
        return;
      }
      if (link !== DESKTOP_PROVIDER_RETURN) pending = undefined;
      navigate(link);
    },
    flush() {
      if (!pending || !canNavigate()) return;
      const link = pending;
      pending = undefined;
      navigate(link);
    },
  };
}

export function revealWindow(win: BrowserWindow) {
  if (win.isMinimized()) win.restore();
  // focus() alone does nothing for a window hidden by close-to-tray.
  win.show();
  win.focus();
}

export async function handleDeepLink(options: {
  rawDeepLink: string;
  resolveAppUrl: () => string;
  logDesktop: (message: string) => void;
  getMainWindow: () => BrowserWindow | null;
  createMainWindow: () => void;
  protocol?: string;
}): Promise<void> {
  const {
    rawDeepLink,
    resolveAppUrl,
    logDesktop,
    getMainWindow,
    createMainWindow,
    protocol = DESKTOP_PROTOCOL,
  } = options;

  // Only the polling renderer has the verifier. Never reload it or create a
  // replacement for a cold return, and compare before any URL normalization.
  if (
    protocol === DESKTOP_PROTOCOL &&
    rawDeepLink === DESKTOP_PROVIDER_RETURN
  ) {
    const existing = getMainWindow();
    if (!existing || existing.isDestroyed()) return;
    revealWindow(existing);
    return;
  }

  const targetUrl = normalizeDeepLinkToAppUrl(rawDeepLink, {
    resolveAppUrl,
    protocol,
  });
  if (!targetUrl) {
    return;
  }

  logDesktop("Handling deep link.");

  let mainWindow = getMainWindow();
  if (!mainWindow) {
    createMainWindow();
    mainWindow = getMainWindow();
  }

  if (!mainWindow) {
    return;
  }

  revealWindow(mainWindow);

  await mainWindow.loadURL(targetUrl);
}

export function registerProtocolClient(
  app: App,
  protocol = DESKTOP_PROTOCOL,
): void {
  // Isolated packaged automation must not replace the user's installed handler.
  if (process.env.NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION === "false") return;
  if (!app.isPackaged && process.platform === "win32") {
    app.setAsDefaultProtocolClient(protocol, process.execPath, [
      process.argv[1],
    ]);
    return;
  }

  app.setAsDefaultProtocolClient(protocol);
}
