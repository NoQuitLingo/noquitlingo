const { app, BrowserWindow } = require("electron");

// Used only by icon generation/tests, with a caller-owned temporary profile.
app.setPath("appData", process.env.NOQUITLINGO_DESKTOP_APP_DATA_DIR);
app.enableSandbox();
app.disableHardwareAcceleration();

app.whenReady().then(async () => {
  const window = new BrowserWindow({
    show: false,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });
  await window.loadURL("data:text/html,<html><body></body></html>");
});
