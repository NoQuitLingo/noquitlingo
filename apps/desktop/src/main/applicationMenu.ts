import {
  Menu,
  app,
  shell,
  type BrowserWindow,
  type MenuItemConstructorOptions,
} from "electron";
import { createMacEditMenu } from "./macEditMenu";

interface SetupApplicationMenuOptions {
  getMainWindow: () => BrowserWindow | null;
  loadWindowUrl: (win: BrowserWindow) => Promise<void>;
  sendRendererKey: (keyCode: string) => void;
  getDesktopLogDir: () => string;
  getDesktopLogPath: () => string;
  checkForUpdatesFromMenu: () => Promise<void>;
}

export function setupApplicationMenu({
  getMainWindow,
  loadWindowUrl,
  sendRendererKey,
  getDesktopLogDir,
  getDesktopLogPath,
  checkForUpdatesFromMenu,
}: SetupApplicationMenuOptions): void {
  const isMac = process.platform === "darwin";

  const template: MenuItemConstructorOptions[] = [];

  if (isMac) {
    template.push(
      {
        label: app.name,
        submenu: [{ role: "about" }, { type: "separator" }, { role: "quit" }],
      },
      createMacEditMenu(),
    );
  }

  template.push(
    {
      label: "File",
      submenu: [
        {
          label: "Retry Load",
          accelerator: "CmdOrCtrl+R",
          click: () => {
            const mainWindow = getMainWindow();
            if (mainWindow) {
              void loadWindowUrl(mainWindow);
            }
          },
        },
        {
          label: "Toggle Play/Pause",
          accelerator: "MediaPlayPause",
          click: () => {
            sendRendererKey("Space");
          },
        },
        {
          label: "Previous Sentence",
          accelerator: "Alt+Up",
          click: () => {
            sendRendererKey("k");
          },
        },
        {
          label: "Next Sentence",
          accelerator: "Alt+Down",
          click: () => {
            sendRendererKey("j");
          },
        },
        {
          label: "Open Log Folder",
          accelerator: "CmdOrCtrl+Shift+L",
          click: async () => {
            await shell.openPath(getDesktopLogDir());
          },
        },
        { type: "separator" },
        isMac ? { role: "close" } : { role: "quit" },
      ],
    },
    {
      label: "View",
      submenu: [
        { role: "reload" },
        { role: "forceReload" },
        { role: "toggleDevTools" },
        { type: "separator" },
        { role: "resetZoom" },
        { role: "zoomIn" },
        { role: "zoomOut" },
        { type: "separator" },
        { role: "togglefullscreen" },
      ],
    },
    {
      label: "Help",
      submenu: [
        {
          label: "Open Desktop Log File",
          click: async () => {
            await shell.openPath(getDesktopLogPath());
          },
        },
        {
          label: "Check for Updates",
          click: () => {
            void checkForUpdatesFromMenu();
          },
        },
      ],
    },
  );

  const menu = Menu.buildFromTemplate(template);
  Menu.setApplicationMenu(menu);
}
