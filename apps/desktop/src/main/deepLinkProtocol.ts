import type { App, BrowserWindow } from "electron";

export const DESKTOP_PROTOCOL = "lumoralingo";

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

  if (parsed.protocol !== `${protocol}:`) {
    return null;
  }

  const host = parsed.hostname ? `/${parsed.hostname}` : "";
  const path = parsed.pathname || "";
  const suffix = `${host}${path}${parsed.search}${parsed.hash}`;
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
    protocol,
  } = options;

  const targetUrl = normalizeDeepLinkToAppUrl(rawDeepLink, {
    resolveAppUrl,
    protocol,
  });
  if (!targetUrl) {
    return;
  }

  logDesktop(`Handling deep link: ${rawDeepLink} -> ${targetUrl}`);

  let mainWindow = getMainWindow();
  if (!mainWindow) {
    createMainWindow();
    mainWindow = getMainWindow();
  }

  if (!mainWindow) {
    return;
  }

  if (mainWindow.isMinimized()) {
    mainWindow.restore();
  }
  mainWindow.focus();

  await mainWindow.loadURL(targetUrl);
}

export function registerProtocolClient(
  app: App,
  protocol = DESKTOP_PROTOCOL,
): void {
  // Isolated packaged automation must not replace the user's installed handler.
  if (process.env.LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION === "false") return;
  if (!app.isPackaged && process.platform === "win32") {
    app.setAsDefaultProtocolClient(protocol, process.execPath, [
      process.argv[1],
    ]);
    return;
  }

  app.setAsDefaultProtocolClient(protocol);
}
