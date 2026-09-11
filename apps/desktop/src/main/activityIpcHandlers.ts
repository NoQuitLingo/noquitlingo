import {
  ipcMain,
  screen,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import { pathToFileURL } from "node:url";
import { IPC_CHANNELS } from "../shared/ipc";
import type { DesktopActivityHub } from "./activityHub";
import type { ContextInspectorWindowController } from "./contextInspectorWindow";
import { resolveContextInspectorHtmlPath } from "./paths";

type ActivityIpcEvent = IpcMainEvent | IpcMainInvokeEvent;

export interface RegisterActivityIpcHandlersOptions {
  getMainWindow: () => BrowserWindow | null;
  getActivityCaptureEnabled: () => boolean;
  isTrustedMainWindowSender: (event: ActivityIpcEvent) => boolean;
  hub: DesktopActivityHub;
  inspector: ContextInspectorWindowController;
  closeInspector: () => Promise<void>;
  logDesktop: (message: string) => void;
}

function isMainFrame(event: ActivityIpcEvent): boolean {
  return Boolean(
    event.senderFrame && event.senderFrame === event.sender.mainFrame,
  );
}

export function registerActivityIpcHandlers({
  getMainWindow,
  getActivityCaptureEnabled,
  isTrustedMainWindowSender,
  hub,
  inspector,
  closeInspector,
  logDesktop,
}: RegisterActivityIpcHandlersOptions): void {
  const inspectorUrl = pathToFileURL(resolveContextInspectorHtmlPath()).href;

  const isCurrentMainWindowSender = (event: ActivityIpcEvent): boolean => {
    const mainWindow = getMainWindow();
    return Boolean(
      mainWindow &&
      !mainWindow.isDestroyed() &&
      event.sender === mainWindow.webContents &&
      isMainFrame(event) &&
      isTrustedMainWindowSender(event),
    );
  };

  const isCurrentInspectorSender = (event: ActivityIpcEvent): boolean => {
    const inspectorWindow = inspector.getWindow();
    return Boolean(
      inspectorWindow &&
      !inspectorWindow.isDestroyed() &&
      event.sender === inspectorWindow.webContents &&
      isMainFrame(event) &&
      event.senderFrame?.url === inspectorUrl,
    );
  };

  const assertCurrentMainWindowSender = (
    event: IpcMainInvokeEvent,
    channel: string,
  ): void => {
    if (isCurrentMainWindowSender(event)) return;
    logDesktop(`Blocked Activity IPC channel ${channel} from non-main sender`);
    throw new Error("Unauthorized Activity IPC sender");
  };

  const assertCurrentInspectorSender = (
    event: IpcMainInvokeEvent,
    channel: string,
  ): void => {
    if (isCurrentInspectorSender(event)) return;
    logDesktop(`Blocked Inspector IPC channel ${channel} from unknown sender`);
    throw new Error("Unauthorized Inspector IPC sender");
  };

  ipcMain.handle(IPC_CHANNELS.activityCaptureGetEnabled, (event) => {
    assertCurrentMainWindowSender(
      event,
      IPC_CHANNELS.activityCaptureGetEnabled,
    );
    return getActivityCaptureEnabled();
  });

  ipcMain.on(IPC_CHANNELS.activityPublishFrame, (event, rawFrame: unknown) => {
    if (!isCurrentMainWindowSender(event)) {
      logDesktop("Blocked Activity frame from non-main sender");
      return;
    }
    if (!getActivityCaptureEnabled()) return;
    const result = hub.ingestDesktopRendererFrame(rawFrame);
    if (!result.accepted) {
      logDesktop(`Rejected Activity frame reason=${result.reason}`);
    }
  });

  ipcMain.handle(IPC_CHANNELS.contextInspectorGetState, (event) => {
    assertCurrentInspectorSender(event, IPC_CHANNELS.contextInspectorGetState);
    return inspector.getState();
  });

  ipcMain.on(
    IPC_CHANNELS.contextInspectorSetPointerMode,
    (event, mode: unknown) => {
      if (!isCurrentInspectorSender(event)) {
        logDesktop(
          "Blocked Context Inspector pointer request from unknown sender",
        );
        return;
      }
      if (
        mode !== "interactive" &&
        mode !== "passthrough" &&
        mode !== "dragging"
      )
        return;
      inspector.setPointerMode(mode);
    },
  );

  ipcMain.on(
    IPC_CHANNELS.contextInspectorSetSurfaceRegions,
    (event, regions: unknown) => {
      if (!isCurrentInspectorSender(event)) {
        logDesktop(
          "Blocked Context Inspector surface request from unknown sender",
        );
        return;
      }
      inspector.setSurfaceRegions(regions);
    },
  );

  ipcMain.handle(IPC_CHANNELS.contextInspectorGetCursorPoint, (event) => {
    assertCurrentInspectorSender(
      event,
      IPC_CHANNELS.contextInspectorGetCursorPoint,
    );
    return screen.getCursorScreenPoint();
  });

  ipcMain.on(IPC_CHANNELS.contextInspectorReady, (event) => {
    if (!isCurrentInspectorSender(event)) {
      logDesktop("Blocked Context Inspector ready signal from unknown sender");
      return;
    }
    inspector.markRendererReady();
  });

  ipcMain.on(IPC_CHANNELS.contextInspectorClose, (event) => {
    if (!isCurrentInspectorSender(event)) {
      logDesktop("Blocked Context Inspector close request from unknown sender");
      return;
    }
    void closeInspector().catch((error) => {
      logDesktop(
        `Failed to close Context Inspector: ${error instanceof Error ? error.message : String(error)}`,
      );
    });
  });
}
