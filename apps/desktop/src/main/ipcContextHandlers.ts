import {
  ipcMain,
  type BrowserWindow,
  type IpcMainEvent,
  type IpcMainInvokeEvent,
} from "electron";
import { pathToFileURL } from "node:url";
import { IPC_CHANNELS } from "../shared/ipc";
import type { DesktopContextHub } from "./contextHub";
import type { ContextInspectorWindowController } from "./contextInspectorWindow";
import { resolveContextInspectorHtmlPath } from "./paths";

type ContextIpcEvent = IpcMainEvent | IpcMainInvokeEvent;

export interface RegisterContextIpcHandlersOptions {
  getMainWindow: () => BrowserWindow | null;
  getContextCaptureEnabled: () => boolean;
  isTrustedMainWindowSender: (event: ContextIpcEvent) => boolean;
  hub: DesktopContextHub;
  inspector: ContextInspectorWindowController;
  closeInspector: () => Promise<void>;
  logDesktop: (message: string) => void;
}

function isMainFrame(event: ContextIpcEvent): boolean {
  return Boolean(
    event.senderFrame && event.senderFrame === event.sender.mainFrame,
  );
}

export function registerContextIpcHandlers({
  getMainWindow,
  getContextCaptureEnabled,
  isTrustedMainWindowSender,
  hub,
  inspector,
  closeInspector,
  logDesktop,
}: RegisterContextIpcHandlersOptions): void {
  const inspectorUrl = pathToFileURL(resolveContextInspectorHtmlPath()).href;

  const isCurrentMainWindowSender = (event: ContextIpcEvent): boolean => {
    const mainWindow = getMainWindow();
    return Boolean(
      mainWindow &&
      !mainWindow.isDestroyed() &&
      event.sender === mainWindow.webContents &&
      isMainFrame(event) &&
      isTrustedMainWindowSender(event),
    );
  };

  const isCurrentInspectorSender = (event: ContextIpcEvent): boolean => {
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
    logDesktop(`Blocked Context IPC channel ${channel} from non-main sender`);
    throw new Error("Unauthorized Context IPC sender");
  };

  const assertCurrentInspectorSender = (
    event: IpcMainInvokeEvent,
    channel: string,
  ): void => {
    if (isCurrentInspectorSender(event)) return;
    logDesktop(`Blocked Inspector IPC channel ${channel} from unknown sender`);
    throw new Error("Unauthorized Inspector IPC sender");
  };

  ipcMain.handle(IPC_CHANNELS.contextCaptureGetEnabled, (event) => {
    assertCurrentMainWindowSender(event, IPC_CHANNELS.contextCaptureGetEnabled);
    return getContextCaptureEnabled();
  });

  ipcMain.on(IPC_CHANNELS.contextPublishFrame, (event, rawFrame: unknown) => {
    if (!isCurrentMainWindowSender(event)) {
      logDesktop("Blocked Context frame from non-main sender");
      return;
    }
    if (!getContextCaptureEnabled()) return;
    const result = hub.ingestDesktopRendererFrame(rawFrame);
    if (!result.accepted) {
      logDesktop(`Rejected Context frame reason=${result.reason}`);
    }
  });

  ipcMain.handle(IPC_CHANNELS.contextInspectorGetState, (event) => {
    assertCurrentInspectorSender(event, IPC_CHANNELS.contextInspectorGetState);
    return hub.getState();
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
      if (mode !== "interactive" && mode !== "passthrough") return;
      inspector.setPointerMode(mode);
    },
  );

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
