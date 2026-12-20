import type { SupportedUiLocale } from "@lumoralingo/i18n";
import { BrowserWindow, screen, type Display, type Rectangle } from "electron";
import type {
  ContextInspectorPointerMode,
  CurrentActivityHubStateV1,
  CurrentActivityInspectorStateV1,
} from "../shared/ipc";
import { IPC_CHANNELS } from "../shared/ipc";
import { desktopColorTokens } from "./designTokens";
import { createContextInspectorPointer } from "./contextInspectorPointer";
import {
  resolveContextInspectorPreloadPath,
  resolveContextInspectorUrl,
} from "./paths";

export interface ContextInspectorWindowControllerOptions {
  getMainWindow: () => BrowserWindow | null;
  getState: () => CurrentActivityHubStateV1;
  subscribeState: (
    listener: (state: CurrentActivityHubStateV1) => void,
  ) => () => void;
  getUiLocale: () => SupportedUiLocale;
  logDesktop: (message: string) => void;
}

export interface ContextInspectorWindowController {
  readonly url: string;
  create: () => BrowserWindow;
  show: () => BrowserWindow;
  destroy: () => void;
  hide: () => void;
  getWindow: () => BrowserWindow | null;
  getState: () => CurrentActivityInspectorStateV1;
  setPointerMode: (mode: ContextInspectorPointerMode) => void;
  setSurfaceRegions: (regions: unknown) => void;
  markRendererReady: () => void;
  reposition: () => void;
  dispose: () => void;
}

function getTargetDisplay(mainWindow: BrowserWindow | null): Display {
  if (mainWindow && !mainWindow.isDestroyed()) {
    return screen.getDisplayMatching(mainWindow.getBounds());
  }
  return screen.getPrimaryDisplay();
}

function boundsEqual(left: Rectangle, right: Rectangle): boolean {
  return (
    left.x === right.x &&
    left.y === right.y &&
    left.width === right.width &&
    left.height === right.height
  );
}

export function createContextInspectorWindowController({
  getMainWindow,
  getState,
  subscribeState,
  getUiLocale,
  logDesktop,
}: ContextInspectorWindowControllerOptions): ContextInspectorWindowController {
  const url = resolveContextInspectorUrl();
  let inspectorWindow: BrowserWindow | null = null;
  let attachedMainWindow: BrowserWindow | null = null;
  let displayListenersAttached = false;
  let rendererReady = false;
  let nativeReadyToShow = false;
  let showRequested = false;
  let pointer: ReturnType<typeof createContextInspectorPointer> | undefined;

  const reposition = () => {
    const win = inspectorWindow;
    if (!win || win.isDestroyed()) return;
    const nextBounds = getTargetDisplay(getMainWindow()).workArea;
    if (!boundsEqual(win.getBounds(), nextBounds)) {
      win.setBounds(nextBounds);
    }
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

  const showIfReady = () => {
    const win = inspectorWindow;
    if (
      showRequested &&
      rendererReady &&
      nativeReadyToShow &&
      win &&
      !win.isDestroyed() &&
      !win.isVisible()
    ) {
      win.showInactive();
    }
  };

  const markRendererReady = () => {
    rendererReady = true;
    showIfReady();
  };

  const toInspectorState = (
    state: CurrentActivityHubStateV1,
  ): CurrentActivityInspectorStateV1 => ({
    ...state,
    uiLocale: getUiLocale(),
  });

  const unsubscribeState = subscribeState((state) => {
    if (!inspectorWindow || inspectorWindow.isDestroyed()) return;
    inspectorWindow.webContents.send(
      IPC_CHANNELS.contextInspectorStateChanged,
      toInspectorState(state),
    );
  });

  const create = (): BrowserWindow => {
    showRequested = true;
    if (inspectorWindow && !inspectorWindow.isDestroyed()) {
      attachMainWindowListeners();
      reposition();
      showIfReady();
      if (!inspectorWindow.webContents.isLoading()) {
        inspectorWindow.webContents.send(
          IPC_CHANNELS.contextInspectorStateChanged,
          toInspectorState(getState()),
        );
      }
      return inspectorWindow;
    }

    rendererReady = false;
    nativeReadyToShow = false;
    const initialBounds = getTargetDisplay(getMainWindow()).workArea;
    const win = new BrowserWindow({
      ...initialBounds,
      frame: false,
      transparent: true,
      backgroundColor: desktopColorTokens.transparentWindowBackground,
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
    pointer = createContextInspectorPointer(win, process.platform, () =>
      screen.getCursorScreenPoint(),
    );
    win.on("show", () => pointer?.setVisible(true));
    win.on("hide", () => pointer?.setVisible(false));
    win.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    win.webContents.on("will-navigate", (event) => event.preventDefault());
    win.webContents.on("did-start-loading", () => {
      pointer?.reset();
      rendererReady = false;
      if (!win.isDestroyed() && win.isVisible()) win.hide();
    });
    win.webContents.on("did-finish-load", () => {
      if (!win.isDestroyed()) {
        win.webContents.send(
          IPC_CHANNELS.contextInspectorStateChanged,
          toInspectorState(getState()),
        );
      }
    });
    win.webContents.on("render-process-gone", (_event, details) => {
      logDesktop(
        `Context Inspector renderer exited reason=${details.reason} exitCode=${details.exitCode}`,
      );
    });
    win.on("ready-to-show", () => {
      nativeReadyToShow = true;
      showIfReady();
    });
    win.on("closed", () => {
      if (inspectorWindow === win) {
        inspectorWindow = null;
        pointer?.dispose();
        pointer = undefined;
        rendererReady = false;
        nativeReadyToShow = false;
        showRequested = false;
        detachDisplayListeners();
        detachMainWindowListeners();
      }
    });

    attachDisplayListeners();
    attachMainWindowListeners();
    void win.loadURL(url);
    return win;
  };

  const destroy = () => {
    pointer?.dispose();
    if (inspectorWindow && !inspectorWindow.isDestroyed()) {
      inspectorWindow.destroy();
    }
    inspectorWindow = null;
    pointer = undefined;
    rendererReady = false;
    nativeReadyToShow = false;
    showRequested = false;
    detachDisplayListeners();
    detachMainWindowListeners();
  };

  return {
    url,
    create,
    getState: () => toInspectorState(getState()),
    show: create,
    destroy,
    hide() {
      showRequested = false;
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
      pointer?.setMode(mode);
    },
    setSurfaceRegions(regions) {
      if (!inspectorWindow || inspectorWindow.isDestroyed()) return;
      pointer?.setRegions(regions);
    },
    markRendererReady,
    reposition,
    dispose() {
      destroy();
      unsubscribeState();
    },
  };
}
