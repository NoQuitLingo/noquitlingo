import { Menu, Tray, nativeImage, type NativeImage } from "electron";
import type { DesktopTaskSummary } from "../shared/ipc";

interface TrayManagerOptions {
  shouldEnableTray: () => boolean;
  loadDesktopIcon: (fileName: string) => NativeImage | null;
  getDesktopTaskSummary: () => DesktopTaskSummary;
  showMainWindow: () => void;
  openTaskCenter: () => void;
  retryLoad: () => void;
  quitApp: () => void;
}

export function createTrayManager({
  shouldEnableTray,
  loadDesktopIcon,
  getDesktopTaskSummary,
  showMainWindow,
  openTaskCenter,
  retryLoad,
  quitApp,
}: TrayManagerOptions) {
  let tray: Tray | null = null;

  const createFallbackTrayIcon = () => {
    const trayPngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAPklEQVR42mNgoAbgton9Tw4epAb8+PUHjNEVYxOnrQHoiskyAFkDWV7AxSYpDHC5iKRApNgAkrwwRJMyJQAAkcScbHCNwLAAAAAASUVORK5CYII=";
    return nativeImage.createFromDataURL(
      `data:image/png;base64,${trayPngBase64}`,
    );
  };

  const normalizeTrayIcon = (icon: NativeImage): NativeImage => {
    if (icon.isEmpty()) {
      return createFallbackTrayIcon();
    }

    const targetSize = process.platform === "darwin" ? 18 : 16;
    const resized = icon.resize({
      width: targetSize,
      height: targetSize,
      quality: "best",
    });

    const pngBuffer = resized.toPNG();
    if (pngBuffer.length > 0) {
      const rasterIcon = nativeImage.createFromBuffer(pngBuffer);
      if (!rasterIcon.isEmpty()) {
        return rasterIcon;
      }
    }

    return resized;
  };

  const resolveFirstAvailableIcon = (
    fileNames: string[],
  ): ReturnType<typeof loadDesktopIcon> => {
    for (const fileName of fileNames) {
      const icon = loadDesktopIcon(fileName);
      if (icon && !icon.isEmpty()) {
        return icon;
      }
    }
    return null;
  };

  const resolveTrayIcon = () => {
    const icon = resolveFirstAvailableIcon([
      "tray-icon.png",
      "tray-icon.ico",
      "tray-icon.svg",
      "app-icon.png",
      "app-icon.ico",
      "app-icon.svg",
    ]);

    if (icon) {
      return normalizeTrayIcon(icon);
    }

    const processIcon = nativeImage.createFromPath(process.execPath);
    if (!processIcon.isEmpty()) {
      return normalizeTrayIcon(processIcon);
    }

    return normalizeTrayIcon(createFallbackTrayIcon());
  };

  const rebuildTrayMenu = (): void => {
    if (!tray) {
      return;
    }

    const summary = getDesktopTaskSummary();
    tray.setToolTip(
      `LumoraLingo (${summary.running} running, ${summary.failed} failed)`,
    );

    const menu = Menu.buildFromTemplate([
      {
        label: `Tasks: ${summary.running} running, ${summary.failed} failed`,
        enabled: false,
      },
      { type: "separator" },
      {
        label: "Show App",
        click: () => {
          showMainWindow();
        },
      },
      {
        label: "Open Task Center",
        click: () => {
          openTaskCenter();
        },
      },
      {
        label: "Retry Load",
        click: () => {
          retryLoad();
        },
      },
      {
        label: "Quit",
        click: () => {
          quitApp();
        },
      },
    ]);

    tray.setContextMenu(menu);
  };

  const setupTray = (): void => {
    if (!shouldEnableTray() || tray) {
      return;
    }

    const trayIcon = resolveTrayIcon();
    if (process.platform === "darwin") {
      trayIcon.setTemplateImage(true);
    }

    tray = new Tray(trayIcon);
    tray.setToolTip("LumoraLingo");
    rebuildTrayMenu();
    tray.on("double-click", () => {
      showMainWindow();
    });
  };

  return {
    setupTray,
    rebuildTrayMenu,
  };
}
