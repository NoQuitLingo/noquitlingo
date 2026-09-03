import { dialog } from "electron";
import electronUpdater from "electron-updater";

import { translateDesktopMessage } from "./i18n";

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
        title: translateDesktopMessage("desktop:updater.unavailableTitle"),
        message: translateDesktopMessage("desktop:updater.unavailableMessage"),
        detail: translateDesktopMessage("desktop:updater.unavailableDetail"),
        buttons: [translateDesktopMessage("desktop:updater.actions.close")],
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
        title: translateDesktopMessage("desktop:updater.checkFailedTitle"),
        message: translateDesktopMessage("desktop:updater.checkFailedMessage"),
        detail: translateDesktopMessage("desktop:updater.checkFailedDetail"),
        buttons: [
          translateDesktopMessage("desktop:updater.actions.tryAgain"),
          translateDesktopMessage("desktop:updater.actions.close"),
        ],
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
        title: translateDesktopMessage("desktop:updater.updateFoundTitle"),
        message: translateDesktopMessage("desktop:updater.updateFoundMessage", {
          version: info.version,
        }),
        detail: translateDesktopMessage("desktop:updater.updateFoundDetail"),
        buttons: [translateDesktopMessage("desktop:updater.actions.ok")],
        noLink: true,
      });
    });

    autoUpdater.on("update-not-available", (info) => {
      logDesktop(`Auto-updater: no updates, current ${info.version}`);
      if (manualUpdateCheckPending) {
        manualUpdateCheckPending = false;
        void dialog.showMessageBox({
          type: "info",
          title: translateDesktopMessage("desktop:updater.upToDateTitle"),
          message: translateDesktopMessage("desktop:updater.upToDateMessage"),
          buttons: [translateDesktopMessage("desktop:updater.actions.ok")],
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
          title: translateDesktopMessage("desktop:updater.readyTitle"),
          message: translateDesktopMessage("desktop:updater.readyMessage", {
            version: info.version,
          }),
          detail: translateDesktopMessage("desktop:updater.readyDetail"),
          buttons: [
            translateDesktopMessage("desktop:updater.actions.restartNow"),
            translateDesktopMessage("desktop:updater.actions.later"),
          ],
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
