import {
  app,
  dialog,
  ipcMain,
  type BrowserWindow,
  type IpcMainInvokeEvent,
} from "electron";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { DesktopDictionaryCatalog } from "./catalog";
import { IPC_CHANNELS } from "../../shared/ipc";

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
      return catalog.request(raw);
    },
  );
  return catalog;
}
