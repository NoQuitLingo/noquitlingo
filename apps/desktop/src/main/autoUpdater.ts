import { dialog } from "electron";
import electronUpdater from "electron-updater";

const { autoUpdater } = electronUpdater;

interface DesktopAutoUpdaterOptions {
  isPackaged: boolean;
  logDesktop: (message: string) => void;
}

function parseBool(value: string | undefined): boolean {
  if (!value) return false;
  return value === "1" || value.toLowerCase() === "true";
}

function shouldEnableAutoUpdate(isPackaged: boolean): boolean {
  return isPackaged && parseBool(process.env.LUMORALINGO_DESKTOP_AUTO_UPDATE);
}

function getAutoUpdateFeedUrl(): string | null {
  const value = process.env.LUMORALINGO_DESKTOP_AUTO_UPDATE_FEED_URL;
  if (!value) {
    return null;
  }
  const trimmed = value.trim();
  return trimmed ? trimmed : null;
}

export function createDesktopAutoUpdater({
  isPackaged,
  logDesktop,
}: DesktopAutoUpdaterOptions) {
  let updateCheckInProgress = false;

  const checkForUpdatesFromMenu = async (): Promise<void> => {
    if (!shouldEnableAutoUpdate(isPackaged)) {
      await dialog.showMessageBox({
        type: "info",
        title: "Auto Update Disabled",
        message:
          "Auto-update is not enabled. Set LUMORALINGO_DESKTOP_AUTO_UPDATE=true in packaged runtime to activate update checks.",
      });
      return;
    }

    if (updateCheckInProgress) {
      return;
    }

    updateCheckInProgress = true;
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logDesktop(`Auto-update check failed: ${message}`);
      await dialog.showMessageBox({
        type: "error",
        title: "Update Check Failed",
        message: message,
      });
    } finally {
      updateCheckInProgress = false;
    }
  };

  const setupAutoUpdater = (): void => {
    if (!shouldEnableAutoUpdate(isPackaged)) {
      logDesktop("Auto-update disabled.");
      return;
    }

    const feedUrl = getAutoUpdateFeedUrl();
    if (feedUrl) {
      autoUpdater.setFeedURL({
        provider: "generic",
        url: feedUrl,
      });
      logDesktop(`Auto-update feed URL set: ${feedUrl}`);
    }

    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on("checking-for-update", () => {
      logDesktop("Auto-updater: checking for updates.");
    });

    autoUpdater.on("update-available", (info) => {
      logDesktop(`Auto-updater: update available ${info.version}`);
      void dialog.showMessageBox({
        type: "info",
        title: "Update Available",
        message: `Version ${info.version} is available and downloading in background.`,
      });
    });

    autoUpdater.on("update-not-available", (info) => {
      logDesktop(`Auto-updater: no updates, current ${info.version}`);
    });

    autoUpdater.on("error", (error) => {
      logDesktop(`Auto-updater error: ${error?.message || String(error)}`);
    });

    autoUpdater.on("update-downloaded", (info) => {
      logDesktop(`Auto-updater: update downloaded ${info.version}`);
      void dialog.showMessageBox({
        type: "info",
        title: "Update Ready",
        message:
          "An update has been downloaded. It will be applied when the app exits.",
      });
    });

    void autoUpdater.checkForUpdates();
  };

  return {
    checkForUpdatesFromMenu,
    setupAutoUpdater,
  };
}
