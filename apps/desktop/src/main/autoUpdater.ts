import {
  app,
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
  type UpdateCommand,
  type UpdateController,
  type UpdatePreferences,
} from "@noquitlingo/shared/updates";
import { noquitlingo } from "../../package.json";
import { UPDATE_IPC_CHANNELS } from "../shared/ipc";
import {
  desktopUpdateTarget,
  withDesktopInstaller,
  type DesktopHandoff,
} from "./desktopInstaller";
import { isUpdateVersion } from "./windowsReleaseCheck";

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
      const { context } = value;
      return (
        record(context) &&
        Object.keys(context).length === 3 &&
        (context.deployment === "hosted" ||
          context.deployment === "self_hosted" ||
          context.deployment === "local") &&
        (context.backend_version === null ||
          (typeof context.backend_version === "string" &&
            context.backend_version.length <= 96 &&
            /^[a-zA-Z0-9._+-]+$/.test(context.backend_version))) &&
        (context.minimum_client_version === null ||
          isUpdateVersion(context.minimum_client_version))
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

declare const __NOQUITLINGO_OFFICIAL_UPDATES__: boolean;

export function createDesktopAutoUpdater(options: {
  rendererOrigin: string | null;
  getMainWindow: () => BrowserWindow | null;
  showMainWindow: () => void;
  isTrustedSender: (event: IpcMainInvokeEvent) => boolean;
  canUpdate: () => boolean;
  install: (
    signal: AbortSignal,
    installing: () => void,
    prepare: DesktopHandoff,
  ) => Promise<void>;
  logDesktop: (message: string) => void;
}) {
  const setting = process.env.NOQUITLINGO_DESKTOP_AUTO_UPDATE;
  const target = desktopUpdateTarget();
  const enabled =
    __NOQUITLINGO_OFFICIAL_UPDATES__ &&
    app.isPackaged &&
    !!target &&
    (setting === undefined ||
      setting === "1" ||
      setting.toLowerCase() === "true") &&
    !!options.rendererOrigin;
  let controller: UpdateController | null = null;
  let preparing = false;
  let hasContext = false;
  let menuPending = false;

  function trustedFrame() {
    const win = options.getMainWindow();
    if (!enabled || !win || win.isDestroyed() || win.webContents.isDestroyed())
      return null;
    const frame = win.webContents.mainFrame;
    if (frame.detached) return null;
    const url = URL.parse(frame.url);
    return url?.protocol === "http:" && url.origin === options.rendererOrigin
      ? frame
      : null;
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
    if (!target) throw new Error("Unsupported update target");
    const path = join(app.getPath("userData"), "desktop-updates.json");
    const current = createUpdateController({
      target: {
        ...target,
        installed_version: app.getVersion(),
        installed_build: null,
        minimum_server_version: noquitlingo.minimumServerVersion,
      },
      fetch,
      preferences: readPreferences(path),
      savePreferences: (preferences) => savePreferences(path, preferences),
      async install(offer, signal, authorize, progress) {
        if (preparing) throw new Error("Update in progress");
        preparing = true;
        try {
          await withDesktopInstaller(
            offer,
            signal,
            () => progress("verifying"),
            async (prepare) => {
              signal.throwIfAborted();
              const installing = await authorize();
              signal.throwIfAborted();
              if (
                controller !== current ||
                !trustedFrame() ||
                !options.canUpdate()
              )
                throw new Error("Update owner unavailable");
              await options.install(signal, installing, async () => {
                const restart = await prepare();
                progress("restarting");
                return restart;
              });
            },
          );
        } catch (error) {
          if (!signal.aborted)
            options.logDesktop(`Desktop update deferred: ${target?.platform}`);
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
      const current = connect();
      if (command.type === "context" || command.type === "startup")
        hasContext = true;
      if (!hasContext) return null;
      const frame = event.senderFrame;
      const result = current.dispatch(command);
      if (
        menuPending &&
        (command.type === "startup" || command.type === "context")
      ) {
        menuPending = false;
        frame?.send(UPDATE_IPC_CHANNELS.requestCheck);
      }
      const state = await result;
      return controller === current && trustedFrame() === frame ? state : null;
    },
  );

  return {
    rendererArguments: enabled
      ? [`--noquitlingo-update-origin=${options.rendererOrigin}`]
      : [],
    disconnect() {
      const retired = controller;
      controller = null;
      hasContext = false;
      retired?.dispose();
    },
    // The menu is another entry to the same renderer-owned manual check. It
    // cannot approve an installer or introduce a second set of result dialogs.
    checkForUpdatesFromMenu: enabled
      ? () => {
          if (!options.canUpdate()) return;
          options.showMainWindow();
          // On macOS the app menu outlives its last window. Deliver one request
          // when a newly opened renderer is ready, not to an empty frame.
          const frame = trustedFrame();
          if (frame && controller) frame.send(UPDATE_IPC_CHANNELS.requestCheck);
          else menuPending = true;
        }
      : undefined,
  };
}
