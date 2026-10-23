const { app, BrowserWindow } = require("electron");
const path = require("node:path");
const url = process.env.FINALE_DEMO_URL || "http://127.0.0.1:5187";
const target = new URL(url);
if (!["127.0.0.1", "localhost"].includes(target.hostname)) {
  throw new Error(
    "The standalone demo accepts only a local development server.",
  );
}
if (process.env.FINALE_DEMO_PROFILE) {
  app.setPath("userData", path.resolve(process.env.FINALE_DEMO_PROFILE));
}
app.whenReady().then(() => {
  const window = new BrowserWindow({
    title: "Book Finale Lab — standalone demo",
    width: 1100,
    height: 900,
    backgroundColor: "#e8e3d9",
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  window.webContents.on("will-navigate", (event, next) => {
    if (new URL(next).origin !== target.origin) event.preventDefault();
  });
  window.loadURL(url);
});
app.on("window-all-closed", () => app.quit());
