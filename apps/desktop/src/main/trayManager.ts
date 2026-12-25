import { Menu, Tray, nativeImage, screen, type NativeImage } from "electron";
import type { DesktopTaskSummary } from "../shared/ipc";
import {
  buildTrayMenuTemplate,
  type TrayContextInspectorControls,
} from "./trayMenu";
import { translateDesktopMessage } from "./i18n";

interface TrayManagerOptions {
  shouldEnableTray: () => boolean;
  isStarting: () => boolean;
  loadDesktopIcon: (fileName: string) => NativeImage | null;
  getDesktopTaskSummary: () => DesktopTaskSummary;
  contextInspector?: TrayContextInspectorControls;
  showMainWindow: () => void;
  openTaskCenter: () => void;
  retryLoad: () => void;
  quitApp: () => void;
}

export function createTrayManager({
  shouldEnableTray,
  isStarting,
  loadDesktopIcon,
  getDesktopTaskSummary,
  contextInspector,
  showMainWindow,
  openTaskCenter,
  retryLoad,
  quitApp,
}: TrayManagerOptions) {
  let tray: Tray | null = null;

  const getWindowsTrayScaleFactor = (): number => {
    if (process.platform !== "win32") {
      return 1;
    }

    try {
      const display = screen.getDisplayNearestPoint(
        screen.getCursorScreenPoint(),
      );
      const scaleFactor = display.scaleFactor;
      if (!Number.isFinite(scaleFactor) || scaleFactor <= 1) {
        return 1;
      }
      return Math.min(scaleFactor, 4);
    } catch {
      return 1;
    }
  };

  const createFallbackTrayIcon = () => {
    const trayPngBase64 =
      "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAPklEQVR42mNgoAbgton9Tw4epAb8+PUHjNEVYxOnrQHoiskyAFkDWV7AxSYpDHC5iKRApNgAkrwwRJMyJQAAkcScbHCNwLAAAAAASUVORK5CYII=";
    return nativeImage.createFromDataURL(
      `data:image/png;base64,${trayPngBase64}`,
    );
  };

  const normalizeTrayIcon = (
    icon: NativeImage,
    scaleFactor = 1,
  ): NativeImage => {
    if (icon.isEmpty()) {
      return createFallbackTrayIcon();
    }

    const targetSize = process.platform === "darwin" ? 18 : 16;
    const rasterScaleFactor = process.platform === "win32" ? scaleFactor : 1;
    const pixelSize = Math.max(
      targetSize,
      Math.round(targetSize * rasterScaleFactor),
    );
    const resized = icon.resize({
      width: pixelSize,
      height: pixelSize,
      quality: "best",
    });

    const pngBuffer = resized.toPNG();
    if (pngBuffer.length > 0) {
      const rasterIcon = nativeImage.createFromBuffer(
        pngBuffer,
        process.platform === "win32"
          ? { scaleFactor: rasterScaleFactor }
          : undefined,
      );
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
    const nativeTrayIcon = resolveFirstAvailableIcon(
      process.platform === "win32"
        ? ["tray-icon-win.ico"]
        : process.platform === "darwin"
          ? ["tray-iconTemplate.png"]
          : [],
    );
    if (nativeTrayIcon) {
      // Keep the Windows ICO path for native size selection and the macOS
      // @2x representation. Resizing/PNG round-tripping discards both.
      return nativeTrayIcon;
    }

    const scaleFactor = getWindowsTrayScaleFactor();
    const icon = resolveFirstAvailableIcon(
      process.platform === "win32"
        ? [
            "tray-icon-win.png",
            "tray-icon-win.svg",
            "tray-icon.png",
            "tray-icon.ico",
            "tray-icon.svg",
            "app-icon.png",
            "app-icon.ico",
            "app-icon.svg",
          ]
        : [
            "tray-icon.png",
            "tray-icon.ico",
            "tray-icon.svg",
            "app-icon.png",
            "app-icon.ico",
            "app-icon.svg",
          ],
    );

    if (icon) {
      return normalizeTrayIcon(icon, scaleFactor);
    }

    const processIcon = nativeImage.createFromPath(process.execPath);
    if (!processIcon.isEmpty()) {
      return normalizeTrayIcon(processIcon, scaleFactor);
    }

    return normalizeTrayIcon(createFallbackTrayIcon(), scaleFactor);
  };

  const rebuildTrayMenu = (): void => {
    if (!tray) {
      return;
    }

    const summary = getDesktopTaskSummary();
    tray.setToolTip(
      translateDesktopMessage("desktop:tray.tooltip", {
        running: summary.running,
        failed: summary.failed,
      }),
    );

    const menu = Menu.buildFromTemplate(
      buildTrayMenuTemplate({
        starting: isStarting(),
        summary,
        translate: translateDesktopMessage,
        contextInspector,
        showMainWindow,
        openTaskCenter,
        retryLoad,
        quitApp,
      }),
    );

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
    rebuildTrayMenu();
    tray.on("double-click", () => {
      if (!isStarting()) showMainWindow();
    });
  };

  return {
    setupTray,
    rebuildTrayMenu,
  };
}
