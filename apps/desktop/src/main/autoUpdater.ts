import { app, dialog, net, shell } from "electron";
import electronUpdater from "electron-updater";

import { translateDesktopMessage } from "./i18n";
import { findWindowsDesktopUpdate } from "./windowsReleaseCheck";

const { autoUpdater } = electronUpdater;

interface DesktopAutoUpdaterOptions {
  isPackaged: boolean;
  logDesktop: (message: string) => void;
}

function parseBool(value: string | undefined): boolean {
  if (!value) return false;
  return value === "1" || value.toLowerCase() === "true";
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
  const updateSetting = process.env.LUMORALINGO_DESKTOP_AUTO_UPDATE;
  const useInstallerUpdater = isPackaged && parseBool(updateSetting);
  const usePublicReleaseCheck =
    isPackaged && process.platform === "win32" && updateSetting === undefined;
  let updateCheckInProgress = false;
  let manualUpdateCheckPending = false;

  const showUpToDate = () =>
    dialog.showMessageBox({
      type: "info",
      title: translateDesktopMessage("desktop:updater.upToDateTitle"),
      message: translateDesktopMessage("desktop:updater.upToDateMessage"),
      buttons: [translateDesktopMessage("desktop:updater.actions.ok")],
      noLink: true,
    });

  const logReleaseCheckFailure = (operation: string, error: unknown) => {
    const name = error instanceof Error ? error.name : "UnknownError";
    logDesktop(
      `Desktop operation failed operation=${operation} errorName=${name}`,
    );
  };

  const checkPublicWindowsReleases = async (
    fromMenu: boolean,
  ): Promise<void> => {
    manualUpdateCheckPending ||= fromMenu;
    if (updateCheckInProgress) return;
    updateCheckInProgress = true;
    try {
      const release = await findWindowsDesktopUpdate(
        (url, init) => net.fetch(url, init),
        app.getVersion(),
        process.arch,
      ).catch(async (error: unknown) => {
        logReleaseCheckFailure("desktop.update.release_check", error);
        if (manualUpdateCheckPending) {
          await dialog.showMessageBox({
            type: "info",
            title: translateDesktopMessage("desktop:updater.checkFailedTitle"),
            message: translateDesktopMessage(
              "desktop:updater.checkFailedMessage",
            ),
            buttons: [translateDesktopMessage("desktop:updater.actions.close")],
            noLink: true,
          });
        }
        return undefined;
      });

      if (release) {
        const choice = await dialog.showMessageBox({
          type: "info",
          title: translateDesktopMessage("desktop:updater.updateFoundTitle"),
          message: translateDesktopMessage(
            "desktop:updater.releaseAvailableMessage",
            {
              version: release.version,
            },
          ),
          buttons: [
            translateDesktopMessage("desktop:updater.actions.viewRelease"),
            translateDesktopMessage("desktop:updater.actions.later"),
          ],
          defaultId: 1,
          cancelId: 1,
          noLink: true,
        });
        if (choice.response === 0) await shell.openExternal(release.url);
      } else if (release === null && manualUpdateCheckPending) {
        await showUpToDate();
      }
    } catch (error) {
      logReleaseCheckFailure("desktop.update.release_feedback", error);
    } finally {
      updateCheckInProgress = false;
      manualUpdateCheckPending = false;
    }
  };

  const checkForUpdatesFromMenu = async (): Promise<void> => {
    if (usePublicReleaseCheck) {
      await checkPublicWindowsReleases(true);
      return;
    }
    if (!useInstallerUpdater) {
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
    if (!useInstallerUpdater) {
      logDesktop("Automatic update installation disabled.");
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
        void showUpToDate();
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
    checkPublicReleasesOnStartup: () =>
      usePublicReleaseCheck
        ? checkPublicWindowsReleases(false)
        : Promise.resolve(),
  };
}
