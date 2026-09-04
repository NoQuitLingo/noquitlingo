import {
  Menu,
  app,
  shell,
  type BrowserWindow,
  type MenuItemConstructorOptions,
} from "electron";
import { translateDesktopMessage } from "./i18n";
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
      label: translateDesktopMessage("desktop:menu.file"),
      submenu: [
        {
          label: translateDesktopMessage("desktop:menu.retryLoad"),
          accelerator: "CmdOrCtrl+R",
          click: () => {
            const mainWindow = getMainWindow();
            if (mainWindow) {
              void loadWindowUrl(mainWindow);
            }
          },
        },
        {
          label: translateDesktopMessage("desktop:menu.togglePlayback"),
          accelerator: "MediaPlayPause",
          click: () => {
            sendRendererKey("Space");
          },
        },
        {
          label: translateDesktopMessage("desktop:menu.previousSentence"),
          accelerator: "Alt+Up",
          click: () => {
            sendRendererKey("k");
          },
        },
        {
          label: translateDesktopMessage("desktop:menu.nextSentence"),
          accelerator: "Alt+Down",
          click: () => {
            sendRendererKey("j");
          },
        },
        {
          label: translateDesktopMessage("desktop:menu.openLogFolder"),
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
      label: translateDesktopMessage("desktop:menu.view"),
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
      label: translateDesktopMessage("desktop:menu.help"),
      submenu: [
        {
          label: translateDesktopMessage("desktop:menu.openLogFile"),
          click: async () => {
            await shell.openPath(getDesktopLogPath());
          },
        },
        {
          label: translateDesktopMessage("desktop:menu.checkForUpdates"),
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
