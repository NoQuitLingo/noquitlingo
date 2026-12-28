import {
  app,
  dialog,
  ipcMain,
  shell,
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
  type UpdateCommand,
  type UpdateController,
  type UpdatePreferences,
} from "@noquitlingo/shared/updates";
import { noquitlingo } from "../../package.json";
import { UPDATE_IPC_CHANNELS } from "../shared/ipc";
import { translateDesktopMessage } from "./i18n";
import { checkManualRelease, manualReleaseAsset } from "./manualReleaseCheck";
import { isUpdateVersion, prepareWindowsUpdate } from "./windowsReleaseCheck";

declare const __NOQUITLINGO_OFFICIAL_UPDATES__: boolean;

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
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
  }
  // An unreadable revision must disable discovery, not reset rollback protection.
  throw new Error("Desktop update preferences unavailable");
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
  const setting = process.env.NOQUITLINGO_DESKTOP_AUTO_UPDATE;
  const manualAsset = manualReleaseAsset(process.platform, process.arch);
  const enabled =
    __NOQUITLINGO_OFFICIAL_UPDATES__ &&
    app.isPackaged &&
    (manualAsset !== null ||
      (process.platform === "win32" && process.arch === "x64")) &&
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

  async function retryCheck() {
    const choice = await dialog.showMessageBox({
      type: "error",
      title: translateDesktopMessage("desktop:updater.checkFailedTitle"),
      message: translateDesktopMessage("desktop:updater.checkFailedMessage"),
      detail: translateDesktopMessage("desktop:updater.checkFailedDetail"),
      buttons: [
        translateDesktopMessage("desktop:updater.actions.tryAgain"),
        translateDesktopMessage("desktop:updater.actions.close"),
      ],
      cancelId: 1,
      noLink: true,
    });
    return choice.response === 0;
  }

  async function checkRelease() {
    if (!manualAsset || menuPending) return;
    const frame = trustedFrame();
    if (!frame) return;
    menuPending = true;
    try {
      while (trustedFrame() === frame && options.canUpdate()) {
        try {
          const version = await checkManualRelease(
            app.getVersion(),
            manualAsset,
          );
          if (trustedFrame() !== frame || !options.canUpdate()) return;
          const { response } = await dialog.showMessageBox({
            type: "info",
            title: translateDesktopMessage(
              version
                ? "desktop:updater.updateFoundTitle"
                : "desktop:updater.upToDateTitle",
            ),
            message: version
              ? translateDesktopMessage(
                  "desktop:updater.releaseAvailableMessage",
                  { version },
                )
              : translateDesktopMessage("desktop:updater.upToDateMessage"),
            buttons: version
              ? [
                  translateDesktopMessage(
                    "desktop:updater.actions.viewRelease",
                  ),
                  translateDesktopMessage("desktop:updater.actions.later"),
                ]
              : [translateDesktopMessage("desktop:updater.actions.ok")],
            cancelId: version ? 1 : 0,
            noLink: true,
          });
          if (
            version &&
            response === 0 &&
            trustedFrame() === frame &&
            options.canUpdate()
          ) {
            await shell.openExternal(
              `https://github.com/NoQuitLingo/noquitlingo/releases/tag/desktop-v${version}`,
            );
          }
          return;
        } catch {
          if (
            trustedFrame() !== frame ||
            !options.canUpdate() ||
            !(await retryCheck())
          )
            return;
        }
      }
    } finally {
      menuPending = false;
    }
  }

  ipcMain.handle(UPDATE_IPC_CHANNELS.checkRelease, (event, ...args) => {
    if (!manualAsset || args.length || !admitted(event))
      throw new Error("Release check unavailable");
    return checkRelease();
  });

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
        minimum_server_version: noquitlingo.minimumServerVersion,
      },
      fetch,
      preferences: readPreferences(path),
      savePreferences: (preferences) => savePreferences(path, preferences),
      async install(offer, signal, authorize) {
        // A retired controller may still be releasing electron-updater's cache.
        if (preparing) throw new Error("Update in progress");
        preparing = true;
        try {
          const apply = await prepareWindowsUpdate(offer, signal);
          signal.throwIfAborted();
          const installing = await authorize();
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
    !manualAsset && args.length === 0 && admitted(event)
      ? connect().getState()
      : null,
  );
  ipcMain.handle(
    UPDATE_IPC_CHANNELS.dispatch,
    async (event, ...args: unknown[]) => {
      const [command] = args;
      if (
        manualAsset ||
        args.length !== 1 ||
        !admitted(event) ||
        !validCommand(command)
      )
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
      ? [
          manualAsset
            ? `--noquitlingo-release-origin=${options.rendererOrigin}`
            : `--noquitlingo-update-origin=${options.rendererOrigin}`,
        ]
      : [],
    disconnect() {
      const retired = controller;
      controller = null;
      hasContext = false;
      retired?.dispose();
    },
    async checkForUpdatesFromMenu() {
      if (menuPending) return;
      if (manualAsset && trustedFrame() && options.canUpdate())
        return checkRelease();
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
            if (!(await retryCheck())) return;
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
