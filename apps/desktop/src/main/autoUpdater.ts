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
  let manualUpdateCheckPending = false;

  const checkForUpdatesFromMenu = async (): Promise<void> => {
    if (!shouldEnableAutoUpdate(isPackaged)) {
      await dialog.showMessageBox({
        type: "info",
        title: "Updates unavailable",
        message: "This installation can't check for updates automatically.",
        detail:
          "Install the latest version from the same place you installed LumoraLingo.",
        buttons: ["Close"],
        noLink: true,
      });
      return;
    }

    if (updateCheckInProgress) {
      return;
    }

    let retryRequested = false;
    updateCheckInProgress = true;
    manualUpdateCheckPending = true;
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      const errorName = error instanceof Error ? error.name : "UnknownError";
      logDesktop(
        `Desktop operation failed operation=desktop.update.check code=update_check_failed errorName=${errorName}`,
      );
      manualUpdateCheckPending = false;
      const response = await dialog.showMessageBox({
        type: "error",
        title: "Couldn't check for updates",
        message: "LumoraLingo couldn't check for updates.",
        detail: "Check your connection, then try again.",
        buttons: ["Try Again", "Close"],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      retryRequested = response.response === 0;
    } finally {
      updateCheckInProgress = false;
      manualUpdateCheckPending = false;
    }

    if (retryRequested) {
      await checkForUpdatesFromMenu();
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
      logDesktop("Auto-update feed configured.");
    }

    autoUpdater.autoDownload = true;
    autoUpdater.autoInstallOnAppQuit = true;

    autoUpdater.on("checking-for-update", () => {
      logDesktop("Auto-updater: checking for updates.");
    });

    autoUpdater.on("update-available", (info) => {
      manualUpdateCheckPending = false;
      logDesktop(`Auto-updater: update available ${info.version}`);
      void dialog.showMessageBox({
        type: "info",
        title: "Update found",
        message: `LumoraLingo ${info.version} is downloading in the background.`,
        detail: "You can keep using the app while the download finishes.",
        buttons: ["OK"],
        noLink: true,
      });
    });

    autoUpdater.on("update-not-available", (info) => {
      logDesktop(`Auto-updater: no updates, current ${info.version}`);
      if (manualUpdateCheckPending) {
        manualUpdateCheckPending = false;
        void dialog.showMessageBox({
          type: "info",
          title: "LumoraLingo is up to date",
          message: "You're using the latest available version.",
          buttons: ["OK"],
          noLink: true,
        });
      }
    });

    autoUpdater.on("error", (error) => {
      const errorName = error instanceof Error ? error.name : "UnknownError";
      logDesktop(
        `Desktop operation failed operation=desktop.update.background code=update_failed errorName=${errorName}`,
      );
    });

    autoUpdater.on("update-downloaded", (info) => {
      logDesktop(`Auto-updater: update downloaded ${info.version}`);
      void dialog
        .showMessageBox({
          type: "info",
          title: "Update ready",
          message: `LumoraLingo ${info.version} is ready to install.`,
          detail:
            "Restart now to apply it, or choose Later to keep working. The update will also install when you exit the app.",
          buttons: ["Restart Now", "Later"],
          defaultId: 0,
          cancelId: 1,
          noLink: true,
        })
        .then((response) => {
          if (response.response === 0) {
            autoUpdater.quitAndInstall();
          }
        })
        .catch((error) => {
          const errorName =
            error instanceof Error ? error.name : "UnknownError";
          logDesktop(
            `Desktop operation failed operation=desktop.update.prompt code=prompt_failed errorName=${errorName}`,
          );
        });
    });

    void autoUpdater.checkForUpdates().catch((error) => {
      const errorName = error instanceof Error ? error.name : "UnknownError";
      logDesktop(
        `Desktop operation failed operation=desktop.update.startup_check code=update_check_failed errorName=${errorName}`,
      );
    });
  };

  return {
    checkForUpdatesFromMenu,
    setupAutoUpdater,
  };
}
