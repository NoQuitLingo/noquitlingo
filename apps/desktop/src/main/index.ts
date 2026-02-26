import { app, BrowserWindow } from "electron";
import { join } from "node:path";

const DEV_URL = "http://127.0.0.1:5173";
const PROD_URL = "http://127.0.0.1:8000";

function resolveAppUrl() {
  if (process.env.NCE_DESKTOP_WEB_URL) {
    return process.env.NCE_DESKTOP_WEB_URL;
  }
  return app.isPackaged ? PROD_URL : DEV_URL;
}

async function loadWindowUrl(win: BrowserWindow, retries = 30) {
  const url = resolveAppUrl();
  try {
    await win.loadURL(url);
  } catch (error) {
    if (retries <= 0) {
      await win.loadFile(join(__dirname, "../renderer/index.html"));
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await loadWindowUrl(win, retries - 1);
  }
}

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 1024,
    minHeight: 700,
    show: false,
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.once("ready-to-show", () => {
    win.show();
  });

  if (!app.isPackaged && process.env.NCE_DESKTOP_OPEN_DEVTOOLS === "true") {
    win.webContents.openDevTools({ mode: "detach" });
  }

  void loadWindowUrl(win);
}

app.whenReady().then(() => {
  createMainWindow();

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createMainWindow();
    }
  });
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});
