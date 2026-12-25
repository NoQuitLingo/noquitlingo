import {
  BrowserWindow,
  type BrowserWindowConstructorOptions,
  type Rectangle,
} from "electron";
import { release as osRelease } from "node:os";
import { desktopColorTokens } from "./designTokens";

const WINDOW_CORNER_RADIUS = 6;

export function getDesktopWindowStyleOptions(): Partial<BrowserWindowConstructorOptions> {
  if (process.platform === "darwin") {
    return {
      titleBarStyle: "hiddenInset",
      backgroundColor: desktopColorTokens.surfaceDesktopCanvas,
      vibrancy: "under-window",
      visualEffectState: "active",
    };
  }

  if (process.platform === "win32") {
    return {
      frame: false,
      titleBarStyle: "hidden",
      roundedCorners: true,
      thickFrame: true,
      backgroundColor: desktopColorTokens.surfaceDesktopCanvas,
      hasShadow: true,
    };
  }

  if (process.platform === "linux") {
    return {
      titleBarStyle: "hidden",
      backgroundColor: desktopColorTokens.surfaceDesktopCanvas,
    };
  }

  return {
    backgroundColor: desktopColorTokens.surfaceDesktopCanvas,
  };
}

function buildRoundedWindowShape(
  width: number,
  height: number,
  radius: number,
): Rectangle[] {
  const safeWidth = Math.max(1, Math.floor(width));
  const safeHeight = Math.max(1, Math.floor(height));
  const safeRadius = Math.max(
    0,
    Math.min(
      Math.floor(radius),
      Math.floor(safeWidth / 2),
      Math.floor(safeHeight / 2),
    ),
  );

  if (safeRadius <= 0) {
    return [{ x: 0, y: 0, width: safeWidth, height: safeHeight }];
  }

  const rows: Rectangle[] = [];
  const centerRectHeight = Math.max(0, safeHeight - safeRadius * 2);

  if (centerRectHeight > 0) {
    rows.push({
      x: 0,
      y: safeRadius,
      width: safeWidth,
      height: centerRectHeight,
    });
  }

  for (let y = 0; y < safeRadius; y += 1) {
    const dy = safeRadius - y - 0.5;
    const inset = Math.max(
      0,
      Math.ceil(safeRadius - Math.sqrt(safeRadius * safeRadius - dy * dy)),
    );
    const rowWidth = Math.max(1, safeWidth - inset * 2);

    rows.push({ x: inset, y, width: rowWidth, height: 1 });
    rows.push({ x: inset, y: safeHeight - y - 1, width: rowWidth, height: 1 });
  }

  return rows;
}

function shouldPreferSystemRoundedCorners(): boolean {
  if (process.platform !== "win32") {
    return false;
  }

  const release = osRelease();
  const build = Number.parseInt(release.split(".")[2] || "0", 10);
  if (!Number.isFinite(build)) {
    return false;
  }

  return build >= 22000;
}

function shouldUseCustomWindowShape(): boolean {
  if (process.platform !== "win32") {
    return false;
  }

  if (shouldPreferSystemRoundedCorners()) {
    return false;
  }

  return process.env.NOQUITLINGO_DESKTOP_ENABLE_LEGACY_SHAPE === "true";
}

export function applyNativeRoundedShape(win: BrowserWindow): void {
  if (!shouldUseCustomWindowShape()) {
    return;
  }

  const winWithShape = win as BrowserWindow & {
    setShape?: (rectangles: Rectangle[]) => void;
  };

  if (typeof winWithShape.setShape !== "function") {
    return;
  }

  const bounds = win.getBounds();
  if (win.isMaximized() || win.isFullScreen()) {
    winWithShape.setShape([
      {
        x: 0,
        y: 0,
        width: Math.max(1, bounds.width),
        height: Math.max(1, bounds.height),
      },
    ]);
    return;
  }

  const shape = buildRoundedWindowShape(
    bounds.width,
    bounds.height,
    WINDOW_CORNER_RADIUS,
  );
  winWithShape.setShape(shape);
}
