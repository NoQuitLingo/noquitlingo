import {
  app,
  dialog,
  ipcMain,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from "electron";
import { randomUUID } from "node:crypto";
import {
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  createUpdateController,
  type UpdateCheckRequest,
  type UpdateCheckResponse,
  type UpdateCommand,
  type UpdateController,
  type UpdatePreferences,
} from "@lumoralingo/shared/updates";
import { lumoralingo } from "../../package.json";
import { UPDATE_IPC_CHANNELS } from "../shared/ipc";
import { translateDesktopMessage } from "./i18n";
import { isUpdateVersion, prepareWindowsUpdate } from "./windowsReleaseCheck";

declare const __LUMORALINGO_OFFICIAL_UPDATES__: boolean;

const CHECK_URL = "https://api.lumoralingo.net/api/updates/check";

/** Deliberately separate from the account API, interceptor chain and user-selected origin. */
async function checkWindowsUpdate(
  input: UpdateCheckRequest,
  signal: AbortSignal,
): Promise<UpdateCheckResponse> {
  const response = await fetch(CHECK_URL, {
    method: "POST",
    credentials: "omit",
    redirect: "error",
    cache: "no-store",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(input),
    signal,
  });
  if (!response.ok || response.redirected || response.url !== CHECK_URL) {
    throw new Error("Update check failed");
  }
  return response.json();
}

function record(value: unknown): value is Record<string, unknown> {
  return (
    typeof value === "object" &&
    value !== null &&
    Object.getPrototypeOf(value) === Object.prototype
  );
}

function validCommand(value: unknown): value is UpdateCommand {
  if (!record(value)) return false;
  const count = Object.keys(value).length;
  if (value.type === "check") return count === 1;
  if (count !== 2) return false;
  switch (value.type) {
    case "channel":
      return value.channel === "stable" || value.channel === "preview";
    case "automatic":
      return typeof value.enabled === "boolean";
    case "later":
    case "install":
      return isUpdateVersion(value.version);
    case "context":
    case "startup": {
      const context = value.context;
      if (!record(context) || Object.keys(context).length !== 3) return false;
      const { deployment, backend_version, minimum_client_version } = context;
      return (
        (deployment === "hosted" ||
          deployment === "self_hosted" ||
          deployment === "local") &&
        (backend_version === null ||
          (typeof backend_version === "string" &&
            backend_version.length <= 96 &&
            /^[a-zA-Z0-9._+-]+$/.test(backend_version))) &&
        (minimum_client_version === null ||
          isUpdateVersion(minimum_client_version))
      );
    }
    default:
      return false;
  }
}

// Separate from account settings, profile recovery and diagnostics exports.
function readPreferences(path: string): unknown {
  try {
    if (statSync(path).size <= 4096)
      return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // A missing or damaged optional preference file must not block startup.
  }
  return null;
}

function savePreferences(path: string, preferences: UpdatePreferences) {
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, JSON.stringify(preferences), {
      flag: "wx",
      mode: 0o600,
    });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
}

export function createDesktopAutoUpdater(options: {
  rendererOrigin: string | null;
  getMainWindow: () => BrowserWindow | null;
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean;
  canUpdate: () => boolean;
  install: (
    signal: AbortSignal,
    installing: () => void,
    quitAndInstall: () => void,
  ) => Promise<void>;
  logDesktop: (message: string) => void;
}) {
  const setting = process.env.LUMORALINGO_DESKTOP_AUTO_UPDATE;
  const enabled =
    __LUMORALINGO_OFFICIAL_UPDATES__ &&
    app.isPackaged &&
    process.platform === "win32" &&
    process.arch === "x64" &&
    (setting === undefined ||
      setting === "1" ||
      setting.toLowerCase() === "true") &&
    !!options.rendererOrigin;
  let controller: UpdateController | null = null;
  let hasContext = false;
  let preparing = false;
  let menuPending = false;

  function trustedFrame() {
    const win = options.getMainWindow();
    if (!enabled || !win || win.isDestroyed() || win.webContents.isDestroyed())
      return null;
    const frame = win.webContents.mainFrame;
    if (frame.detached) return null;
    const url = URL.parse(frame.url);
    if (url?.protocol !== "http:" || url.origin !== options.rendererOrigin)
      return null;
    return frame;
  }

  function admitted(event: IpcMainInvokeEvent) {
    return (
      !!event.senderFrame &&
      event.senderFrame === trustedFrame() &&
      event.sender === options.getMainWindow()?.webContents &&
      options.isTrustedSender(event) &&
      options.canUpdate()
    );
  }

  function connect(): UpdateController {
    if (controller) return controller;
    const path = join(app.getPath("userData"), "desktop-updates.json");
    const current = createUpdateController({
      target: {
        platform: "windows",
        distribution: "nsis",
        arch: "x64",
        installed_version: app.getVersion(),
        installed_build: null,
        minimum_server_version: lumoralingo.minimumServerVersion,
      },
      check: checkWindowsUpdate,
      preferences: readPreferences(path),
      savePreferences: (preferences) => savePreferences(path, preferences),
      async install(offer, signal, installing) {
        // A retired controller may still be releasing electron-updater's cache.
        if (preparing) throw new Error("Update in progress");
        preparing = true;
        try {
          const apply = await prepareWindowsUpdate(offer, signal);
          signal.throwIfAborted();
          if (!trustedFrame() || !options.canUpdate())
            throw new Error("Update unavailable");
          await options.install(signal, installing, apply);
        } catch (error) {
          if (!signal.aborted)
            options.logDesktop("Desktop update installation deferred.");
          throw error;
        } finally {
          preparing = false;
        }
      },
    });
    controller = current;
    current.subscribe((state) => {
      if (controller === current)
        trustedFrame()?.send(UPDATE_IPC_CHANNELS.changed, state);
    });
    return current;
  }

  ipcMain.handle(UPDATE_IPC_CHANNELS.getState, (event, ...args) =>
    args.length === 0 && admitted(event) ? connect().getState() : null,
  );
  ipcMain.handle(
    UPDATE_IPC_CHANNELS.dispatch,
    async (event, ...args: unknown[]) => {
      const [command] = args;
      if (args.length !== 1 || !admitted(event) || !validCommand(command))
        return null;
      if (command.type === "startup" || command.type === "context")
        hasContext = true;
      if (!hasContext) return null;
      const current = connect();
      const state = await current.dispatch(command);
      return controller === current && trustedFrame() === event.senderFrame
        ? state
        : null;
    },
  );

  return {
    rendererArguments: enabled
      ? [`--lumoralingo-update-origin=${options.rendererOrigin}`]
      : [],
    disconnect() {
      const retired = controller;
      controller = null;
      hasContext = false;
      retired?.dispose();
    },
    async checkForUpdatesFromMenu() {
      if (menuPending) return;
      const current = controller;
      if (current && hasContext && trustedFrame() && options.canUpdate()) {
        menuPending = true;
        try {
          // The web prompt is shared. Only the native menu needs its own
          // feedback when there is no prompt to show.
          while (
            controller === current &&
            trustedFrame() &&
            options.canUpdate()
          ) {
            const state = await current.dispatch({ type: "check" });
            if (
              controller !== current ||
              !trustedFrame() ||
              !options.canUpdate()
            )
              return;
            if (state.phase === "current") {
              const message = {
                compatible: "settings:updates.current",
                unknown: "settings:updates.unknown",
                client_too_old: "settings:updates.noUpgrade",
                server_too_old: "settings:updates.serverTooOld",
              } as const;
              await dialog.showMessageBox({
                type: "info",
                title: translateDesktopMessage("desktop:menu.checkForUpdates"),
                message: translateDesktopMessage(message[state.compatibility]),
                buttons: [
                  translateDesktopMessage("desktop:updater.actions.ok"),
                ],
              });
            }
            if (state.phase !== "error") return;
            const choice = await dialog.showMessageBox({
              type: "error",
              title: translateDesktopMessage(
                "desktop:updater.checkFailedTitle",
              ),
              message: translateDesktopMessage(
                "desktop:updater.checkFailedMessage",
              ),
              detail: translateDesktopMessage(
                "desktop:updater.checkFailedDetail",
              ),
              buttons: [
                translateDesktopMessage("desktop:updater.actions.tryAgain"),
                translateDesktopMessage("desktop:updater.actions.close"),
              ],
              cancelId: 1,
              noLink: true,
            });
            if (choice.response !== 0) return;
          }
        } finally {
          menuPending = false;
        }
        return;
      }
      await dialog.showMessageBox({
        type: "info",
        title: translateDesktopMessage("desktop:updater.unavailableTitle"),
        message: translateDesktopMessage("desktop:updater.unavailableMessage"),
        detail: translateDesktopMessage("desktop:updater.unavailableDetail"),
        buttons: [translateDesktopMessage("desktop:updater.actions.close")],
        noLink: true,
      });
    },
  };
}
