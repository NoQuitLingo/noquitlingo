export const IPC_CHANNELS = {
  retryLoad: "desktop:retry-load",
  writeRendererLog: "desktop:renderer-log",
  openLogDir: "desktop:open-log-dir",
  openExternal: "desktop:open-external",
  getRuntimeInfo: "desktop:get-runtime-info",
  upsertTask: "desktop:task-upsert",
  removeTask: "desktop:task-remove",
  listTasks: "desktop:task-list",
  clearTasks: "desktop:task-clear",
  openFileDialog: "desktop:open-file-dialog",
  pickFileFromDialog: "desktop:pick-file-from-dialog",
  saveFileToDialog: "desktop:save-file-to-dialog",
  saveFileToPath: "desktop:save-file-to-path",
  getSettingsSnapshot: "desktop:get-settings-snapshot",
  saveSettingsSnapshot: "desktop:save-settings-snapshot",
  exportDiagnosticsBundle: "desktop:export-diagnostics-bundle",
  openDirectoryDialog: "desktop:open-directory-dialog",
  readClipboardText: "desktop:read-clipboard-text",
  writeClipboardText: "desktop:write-clipboard-text",
  showNotification: "desktop:show-notification",
  getSystemPath: "desktop:get-system-path",
  readTextFile: "desktop:read-text-file",
  readBinaryFile: "desktop:read-binary-file",
  writeTextFile: "desktop:write-text-file",
  deletePath: "desktop:delete-path",
  pathExists: "desktop:path-exists",
  statPath: "desktop:stat-path",
  listDirectory: "desktop:list-directory",
  windowMinimize: "desktop:window-minimize",
  windowToggleMaximize: "desktop:window-toggle-maximize",
  windowClose: "desktop:window-close",
} as const;

export type DesktopRendererLogLevel = "log" | "warn" | "error" | "info" | "debug";

export type DesktopRendererLogCategory =
  | "user_input"
  | "agent_output"
  | "function_call"
  | "audio"
  | "network"
  | "lifecycle"
  | "general";

export type DesktopRendererLogPayload = {
  level: DesktopRendererLogLevel;
  message: string;
  data: Record<string, string | undefined>;
  category: DesktopRendererLogCategory;
  timestamp: string;
};

export type RuntimeInfo = {
  platform: NodeJS.Platform;
  appVersion: string;
  backendMode: string;
  appUrl: string;
  logPath: string;
};

export type DesktopTaskSummary = {
  running: number;
  failed: number;
};

export type DesktopTaskStatus = "in_progress" | "error" | "done";

export type DesktopTaskCategory = "download" | "transcript";

export type DesktopTaskRecord = {
  id: string;
  title: string;
  category: DesktopTaskCategory;
  status: DesktopTaskStatus;
  detail?: string;
  updatedAt: string;
};

export type DesktopTaskInput = {
  id: string;
  title: string;
  category: DesktopTaskCategory;
  status: DesktopTaskStatus;
  detail?: string;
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

export type PickFileDialogRequest = {
  title?: string;
  defaultPath?: string;
  filters?: DialogFileFilter[];
};

export type PickedFilePayload = {
  fileName: string;
  mimeType: string;
  dataBase64: string;
};

export type ReadBinaryFilePayload = {
  fileName: string;
  mimeType: string;
  dataBase64: string;
};

export type SaveFileDialogRequest = {
  title?: string;
  defaultPath?: string;
  defaultFileName?: string;
  filters?: DialogFileFilter[];
  dataBase64: string;
};

export type SaveFileToPathRequest = {
  directoryPath: string;
  fileName: string;
  dataBase64: string;
};

export type SaveFileToPathResult = {
  ok: boolean;
  savedPath?: string;
  errorCode?: "invalid_request" | "write_failed";
  errorMessage?: string;
};

export type DesktopNotificationRequest = {
  title: string;
  body: string;
};

export type WriteTextFileRequest = {
  filePath: string;
  content: string;
};

export type DesktopPathStat = {
  exists: boolean;
  isDirectory: boolean;
  size: number;
  mtimeMs: number;
};

export type DesktopDirectoryEntry = {
  name: string;
  path: string;
  isDirectory: boolean;
  size: number;
  mtimeMs: number;
};
