import type { CSSProperties } from "react";

type DragRegionStyle = CSSProperties & {
  WebkitAppRegion?: "drag" | "no-drag";
};

type DesktopWindowControlsApi = {
  minimizeWindow: () => Promise<boolean>;
  toggleMaximizeWindow: () => Promise<boolean>;
  closeWindow: () => Promise<boolean>;
};

export const desktopDragRegionStyle: DragRegionStyle = {
  WebkitAppRegion: "drag",
};

export const desktopNoDragRegionStyle: DragRegionStyle = {
  WebkitAppRegion: "no-drag",
};

export function isMacDesktopShell(): boolean {
  return (
    typeof window !== "undefined" &&
    window.noQuitLingoDesktop?.platform === "darwin"
  );
}

export function getDesktopWindowControls(): DesktopWindowControlsApi | null {
  if (typeof window === "undefined") {
    return null;
  }

  const desktopApi = window.noQuitLingoDesktop;
  if (
    !desktopApi?.minimizeWindow ||
    !desktopApi.toggleMaximizeWindow ||
    !desktopApi.closeWindow
  ) {
    return null;
  }

  return {
    minimizeWindow: desktopApi.minimizeWindow,
    toggleMaximizeWindow: desktopApi.toggleMaximizeWindow,
    closeWindow: desktopApi.closeWindow,
  };
}

export function getCustomDesktopWindowControls(): DesktopWindowControlsApi | null {
  if (isMacDesktopShell()) {
    return null;
  }
  return getDesktopWindowControls();
}
