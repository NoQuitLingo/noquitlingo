export const IPC_CHANNELS = {
  retryLoad: "desktop:retry-load",
  openLogDir: "desktop:open-log-dir",
  openExternal: "desktop:open-external",
  getRuntimeInfo: "desktop:get-runtime-info",
  openFileDialog: "desktop:open-file-dialog",
  openDirectoryDialog: "desktop:open-directory-dialog",
  readClipboardText: "desktop:read-clipboard-text",
  writeClipboardText: "desktop:write-clipboard-text",
  showNotification: "desktop:show-notification",
  getSystemPath: "desktop:get-system-path",
} as const;

export type RuntimeInfo = {
  platform: NodeJS.Platform;
  appVersion: string;
  backendMode: string;
  appUrl: string;
  logPath: string;
};

export type NativePathName =
  | "home"
  | "downloads"
  | "documents"
  | "desktop"
  | "temp"
  | "appData";

export type DialogFileFilter = {
  name: string;
  extensions: string[];
};

export type OpenFileDialogRequest = {
  title?: string;
  defaultPath?: string;
  filters?: DialogFileFilter[];
  multiSelections?: boolean;
};

export type OpenDirectoryDialogRequest = {
  title?: string;
  defaultPath?: string;
};

export type DesktopNotificationRequest = {
  title: string;
  body: string;
};
