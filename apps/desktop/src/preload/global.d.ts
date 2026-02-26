import type {
  DesktopNotificationRequest,
  NativePathName,
  OpenDirectoryDialogRequest,
  OpenFileDialogRequest,
  RuntimeInfo,
} from "../shared/ipc";

type NceDesktopApi = {
  platform: NodeJS.Platform;
  retryLoad: () => void;
  openLogDir: () => Promise<string>;
  openExternal: (url: string) => Promise<boolean>;
  getRuntimeInfo: () => Promise<RuntimeInfo>;
  openFileDialog: (request?: OpenFileDialogRequest) => Promise<string[]>;
  openDirectoryDialog: (
    request?: OpenDirectoryDialogRequest,
  ) => Promise<string | null>;
  readClipboardText: () => Promise<string>;
  writeClipboardText: (value: string) => Promise<boolean>;
  showNotification: (request: DesktopNotificationRequest) => Promise<boolean>;
  getSystemPath: (name: NativePathName) => Promise<string | null>;
};

declare global {
  interface Window {
    nceDesktop?: NceDesktopApi;
  }
}

export {};
