import { BrowserWindow, screen, type Display } from "electron";
import type {
  ContextInspectorPointerMode,
  ContextInspectorStateV1,
} from "../shared/ipc";
import { IPC_CHANNELS } from "../shared/ipc";
import {
  resolveContextInspectorHtmlPath,
  resolveContextInspectorPreloadPath,
} from "./paths";

const INSPECTOR_WIDTH = 420;
const INSPECTOR_HEIGHT = 1_240;
const INSPECTOR_MARGIN_DIP = 16;
// BrowserWindow treats the CSS keyword "transparent" as white; use explicit alpha.
const TRANSPARENT_WINDOW_BACKGROUND = "#00000000";

export interface ContextInspectorWindowControllerOptions {
  getMainWindow: () => BrowserWindow | null;
  getState: () => ContextInspectorStateV1;
  subscribeState: (
    listener: (state: ContextInspectorStateV1) => void,
  ) => () => void;
  logDesktop: (message: string) => void;
}

export interface ContextInspectorWindowController {
  create: () => BrowserWindow;
  show: () => BrowserWindow;
  destroy: () => void;
  hide: () => void;
  getWindow: () => BrowserWindow | null;
  setPointerMode: (mode: ContextInspectorPointerMode) => void;
  reposition: () => void;
  dispose: () => void;
}

function getTargetDisplay(mainWindow: BrowserWindow | null): Display {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return screen.getDisplayMatching(mainWindow.getBounds());
  }
  return screen.getPrimaryDisplay();
}

export function createContextInspectorWindowController({
  getMainWindow,
  getState,
  subscribeState,
  logDesktop,
}: ContextInspectorWindowControllerOptions): ContextInspectorWindowController {
  let inspectorWindow: BrowserWindow | null = null;
  let attachedMainWindow: BrowserWindow | null = null;
  let displayListenersAttached = false;

  const reposition = () => {
    const win = inspectorWindow;
    if (!win || win.isDestroyed()) return;
    const { workArea } = getTargetDisplay(getMainWindow());
    const width = Math.min(
      INSPECTOR_WIDTH,
      Math.max(280, workArea.width - INSPECTOR_MARGIN_DIP * 2),
    );
    const height = Math.min(
      INSPECTOR_HEIGHT,
      Math.max(320, workArea.height - INSPECTOR_MARGIN_DIP * 2),
    );
    win.setBounds({
      x: Math.round(
        Math.max(
          workArea.x,
          workArea.x + workArea.width - width - INSPECTOR_MARGIN_DIP,
        ),
      ),
      y: Math.round(
        Math.max(
          workArea.y,
          workArea.y + workArea.height - height - INSPECTOR_MARGIN_DIP,
        ),
      ),
      width,
      height,
    });
  };

  const onDisplayChanged = () => reposition();

  const attachDisplayListeners = () => {
    if (displayListenersAttached) return;
    screen.on("display-added", onDisplayChanged);
    screen.on("display-removed", onDisplayChanged);
    screen.on("display-metrics-changed", onDisplayChanged);
    displayListenersAttached = true;
  };

  const detachDisplayListeners = () => {
    if (!displayListenersAttached) return;
    screen.removeListener("display-added", onDisplayChanged);
    screen.removeListener("display-removed", onDisplayChanged);
    screen.removeListener("display-metrics-changed", onDisplayChanged);
    displayListenersAttached = false;
  };

  const detachMainWindowListeners = () => {
    if (attachedMainWindow && !attachedMainWindow.isDestroyed()) {
      attachedMainWindow.removeListener("move", reposition);
      attachedMainWindow.removeListener("resize", reposition);
    }
    attachedMainWindow = null;
  };

  const attachMainWindowListeners = () => {
    const nextMainWindow = getMainWindow();
    if (attachedMainWindow === nextMainWindow) return;
    detachMainWindowListeners();
    attachedMainWindow = nextMainWindow;
    if (attachedMainWindow && !attachedMainWindow.isDestroyed()) {
      attachedMainWindow.on("move", reposition);
      attachedMainWindow.on("resize", reposition);
    }
  };

  const unsubscribeState = subscribeState((state) => {
    if (!inspectorWindow || inspectorWindow.isDestroyed()) return;
    inspectorWindow.webContents.send(
      IPC_CHANNELS.contextInspectorStateChanged,
      state,
    );
  });

  const create = (): BrowserWindow => {
    if (inspectorWindow && !inspectorWindow.isDestroyed()) {
      attachMainWindowListeners();
      reposition();
      if (!inspectorWindow.isVisible()) inspectorWindow.showInactive();
      if (!inspectorWindow.webContents.isLoading()) {
        inspectorWindow.webContents.send(
          IPC_CHANNELS.contextInspectorStateChanged,
          getState(),
        );
      }
      return inspectorWindow;
    }

    const win = new BrowserWindow({
      width: INSPECTOR_WIDTH,
      height: INSPECTOR_HEIGHT,
      frame: false,
      transparent: true,
      backgroundColor: TRANSPARENT_WINDOW_BACKGROUND,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      show: false,
      hasShadow: false,
      webPreferences: {
        preload: resolveContextInspectorPreloadPath(),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    inspectorWindow = win;
    win.setAlwaysOnTop(true, "floating");
    win.setIgnoreMouseEvents(true, { forward: true });
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.webContents.on("did-finish-load", () => {
      if (!win.isDestroyed()) {
        win.webContents.send(
          IPC_CHANNELS.contextInspectorStateChanged,
          getState(),
        );
      }
    });
    win.webContents.on("render-process-gone", (_event, details) => {
      logDesktop(
        `Context Inspector renderer exited reason=${details.reason} exitCode=${details.exitCode}`,
      );
    });
    win.once("ready-to-show", () => {
      if (!win.isDestroyed()) win.showInactive();
    });
    win.on("closed", () => {
      if (inspectorWindow === win) {
        inspectorWindow = null;
        detachDisplayListeners();
        detachMainWindowListeners();
      }
    });

    attachDisplayListeners();
    attachMainWindowListeners();
    reposition();
    void win.loadFile(resolveContextInspectorHtmlPath());
    return win;
  };

  const destroy = () => {
    if (inspectorWindow && !inspectorWindow.isDestroyed()) {
      inspectorWindow.destroy();
    }
    inspectorWindow = null;
    detachDisplayListeners();
    detachMainWindowListeners();
  };

  return {
    create,
    show: create,
    destroy,
    hide() {
      if (inspectorWindow && !inspectorWindow.isDestroyed()) {
        inspectorWindow.hide();
      }
    },
    getWindow: () =>
      inspectorWindow && !inspectorWindow.isDestroyed()
        ? inspectorWindow
        : null,
    setPointerMode(mode) {
      const win = inspectorWindow;
      if (!win || win.isDestroyed()) return;
      if (mode === "interactive") {
        win.setIgnoreMouseEvents(false);
      } else {
        win.setIgnoreMouseEvents(true, { forward: true });
      }
    },
    reposition,
    dispose() {
      destroy();
      unsubscribeState();
    },
  };
}
