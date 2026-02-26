import type {
  DesktopTaskInput,
  DesktopTaskRecord,
  DesktopTaskSummary,
  DesktopNotificationRequest,
  NativePathName,
  OpenDirectoryDialogRequest,
  OpenFileDialogRequest,
  PickFileDialogRequest,
  PickedFilePayload,
  RuntimeInfo,
  SaveFileDialogRequest,
  SaveFileToPathResult,
  SaveFileToPathRequest,
} from "../shared/ipc";

type NceDesktopApi = {
  platform: NodeJS.Platform;
  retryLoad: () => void;
  openLogDir: () => Promise<string>;
  openExternal: (url: string) => Promise<boolean>;
  getRuntimeInfo: () => Promise<RuntimeInfo>;
  updateTaskSummary: (summary: DesktopTaskSummary) => Promise<boolean>;
  upsertTask: (task: DesktopTaskInput) => Promise<boolean>;
  removeTask: (taskId: string) => Promise<boolean>;
  listTasks: () => Promise<DesktopTaskRecord[]>;
  clearTasks: () => Promise<boolean>;
  openFileDialog: (request?: OpenFileDialogRequest) => Promise<string[]>;
  pickFileFromDialog: (
    request?: PickFileDialogRequest,
  ) => Promise<PickedFilePayload | null>;
  saveFileToDialog: (request: SaveFileDialogRequest) => Promise<boolean>;
  saveFileToPath: (
    request: SaveFileToPathRequest,
  ) => Promise<SaveFileToPathResult>;
  getSettingsSnapshot: () => Promise<Record<string, unknown> | null>;
  saveSettingsSnapshot: (settings: Record<string, unknown>) => Promise<boolean>;
  exportDiagnosticsBundle: () => Promise<string | null>;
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
