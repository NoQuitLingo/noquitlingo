import {
  app,
  dialog,
  ipcMain,
  protocol,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from "electron";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DesktopDictionaryCatalog } from "./catalog";
import { DesktopDictionaryPresentation } from "./presentation";
import { DesktopDictionaryRuntime } from "./runtime";
import { localDictionariesEnabled } from "./runtimeGate";
import {
  validateLocalDictionaryRequest,
  type LocalDictionaryRequest,
} from "@noquitlingo/shared/local-dictionaries";
import { IPC_CHANNELS } from "../../shared/ipc";

// Included in the single pre-ready registration call. Repeated calls can
// replace Chromium privilege lists, silently losing secure/fetch support.
export const DICTIONARY_PROTOCOL_SCHEME: Electron.CustomScheme = {
  scheme: "noquitlingo-dictionary",
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
  },
};

export function registerLocalDictionaryIpc(options: {
  getMainWindow: () => BrowserWindow | null;
  assertTrustedIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}) {
  // MAS security-scoped bookmark lifecycle is not qualified. Fail closed there.
  const supported = localDictionariesEnabled();
  const executable = app.isPackaged
    ? join(
        process.resourcesPath,
        "mdict",
        process.platform,
        process.arch,
        "mdict-host" + (process.platform === "win32" ? ".exe" : ""),
      )
    : fileURLToPath(
        new URL(
          "../../../../packages/native/mdict-reader/target/release/mdict-host" +
            (process.platform === "win32" ? ".exe" : ""),
          import.meta.url,
        ),
      );
  const catalog = new DesktopDictionaryCatalog(
    join(app.getPath("userData"), "linked-dictionaries"),
    executable,
    supported,
    async () => {
      const window = options.getMainWindow();
      const picker = {
        properties: ["openDirectory"] as Array<"openDirectory">,
      };
      const result = window
        ? await dialog.showOpenDialog(window, picker)
        : await dialog.showOpenDialog(picker);
      return result.canceled ? null : (result.filePaths[0] ?? null);
    },
  );
  const bridgePath = app.isPackaged
    ? join(process.resourcesPath, "mdict", "bridge.js")
    : fileURLToPath(
        new URL(
          "../../../../packages/shared/src/localDictionaries/presentation/bridge.js",
          import.meta.url,
        ),
      );
  let bridge = "";
  try {
    bridge = readFileSync(bridgePath, "utf8");
  } catch {
    /* missing packaged bridge fails closed, not app startup */
  }
  const presentations = new DesktopDictionaryPresentation(catalog, bridge);
  const runtime = new DesktopDictionaryRuntime(
    catalog,
    options.getMainWindow,
    (event) => {
      const window = options.getMainWindow();
      if (window && !window.isDestroyed())
        window.webContents.send(IPC_CHANNELS.dictionaryRuntimeEvent, event);
    },
  );
  ipcMain.handle(
    IPC_CHANNELS.dictionaryRuntimeRequest,
    (event, raw: unknown) => {
      options.assertTrustedIpcSender(
        event,
        IPC_CHANNELS.dictionaryRuntimeRequest,
      );
      presentations.retire();
      return runtime.request(raw);
    },
  );
  protocol.handle("noquitlingo-dictionary", (request) =>
    presentations.respond(request),
  );
  catalog.subscribe(() => {
    const window = options.getMainWindow();
    if (window && !window.isDestroyed())
      window.webContents.send(IPC_CHANNELS.localDictionariesChanged);
  });
  ipcMain.handle(
    IPC_CHANNELS.localDictionariesRequest,
    async (event, raw: unknown) => {
      options.assertTrustedIpcSender(
        event,
        IPC_CHANNELS.localDictionariesRequest,
      );
      let request: LocalDictionaryRequest;
      try {
        request = validateLocalDictionaryRequest(raw);
      } catch {
        return { status: "error", code: "invalid-request" };
      }
      if (request.operation.startsWith("presentation-")) {
        runtime.retire();
        return presentations.request(request);
      }
      if (request.operation === "cancel")
        presentations.cancel(request.requestId);
      if (
        [
          "retire",
          "unlink",
          "enabled",
          "refresh",
          "reconnect",
          "rebuild",
          "resources-assign",
        ].includes(request.operation)
      ) {
        presentations.retire();
        runtime.retire();
      }
      return catalog.request(request);
    },
  );
  return {
    resume: () => catalog.resume(),
    close: async () => {
      presentations.retire();
      runtime.retire();
      await catalog.close();
    },
  };
}
