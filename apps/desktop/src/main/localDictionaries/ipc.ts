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
import {
  validateLocalDictionaryRequest,
  type LocalDictionaryRequest,
} from "@lumoralingo/shared/local-dictionaries";
import { IPC_CHANNELS } from "../../shared/ipc";

// Before app.ready; no service workers, bypassCSP or file privileges.
protocol.registerSchemesAsPrivileged([
  {
    scheme: "lumora-dictionary",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);

export function registerLocalDictionaryIpc(options: {
  getMainWindow: () => BrowserWindow | null;
  assertTrustedIpcSender: (event: IpcMainInvokeEvent, channel: string) => void;
}) {
  // MAS security-scoped bookmark lifecycle is not qualified. Fail closed there.
  const supported =
    process.env.LUMORALINGO_LINKED_DICTIONARIES_EXPERIMENTAL === "1" &&
    !process.mas;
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
  protocol.handle("lumora-dictionary", (request) =>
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
      if (request.operation.startsWith("presentation-"))
        return presentations.request(request);
      if (request.operation === "cancel")
        presentations.cancel(request.requestId);
      if (
        [
          "retire",
          "unlink",
          "policy",
          "enabled",
          "refresh",
          "reconnect",
          "rebuild",
        ].includes(request.operation)
      )
        presentations.retire();
      return catalog.request(request);
    },
  );
  return {
    close: async () => {
      presentations.retire();
      await catalog.close();
    },
  };
}
