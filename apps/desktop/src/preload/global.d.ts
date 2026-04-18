import type {
  DesktopRendererLogPayload,
  DesktopDirectoryEntry,
  DesktopPathStat,
  DesktopTaskInput,
  DesktopTaskRecord,
  DesktopNotificationRequest,
  NativePathName,
  OpenDirectoryDialogRequest,
  OpenFileDialogRequest,
  PickFileDialogRequest,
  PickedFilePayload,
  ReadBinaryFilePayload,
  RuntimeInfo,
  SaveFileDialogRequest,
  SaveFileToPathResult,
  SaveFileToPathRequest,
  WriteTextFileRequest,
} from "../shared/ipc";

type LumoraDesktopApi = {
  platform: NodeJS.Platform;
  retryLoad: () => void;
  writeRendererLog: (payload: DesktopRendererLogPayload) => Promise<boolean>;
  openLogDir: () => Promise<string>;
  openExternal: (url: string) => Promise<boolean>;
  getRuntimeInfo: () => Promise<RuntimeInfo>;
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
  readTextFile: (filePath: string) => Promise<string | null>;
  readBinaryFile: (filePath: string) => Promise<ReadBinaryFilePayload | null>;
  writeTextFile: (request: WriteTextFileRequest) => Promise<boolean>;
  deletePath: (filePath: string) => Promise<boolean>;
  pathExists: (filePath: string) => Promise<boolean>;
  statPath: (filePath: string) => Promise<DesktopPathStat | null>;
  listDirectory: (directoryPath: string) => Promise<DesktopDirectoryEntry[]>;
  minimizeWindow: () => Promise<boolean>;
  toggleMaximizeWindow: () => Promise<boolean>;
  closeWindow: () => Promise<boolean>;
};

declare global {
  interface Window {
    lumoraDesktop?: LumoraDesktopApi;
  }
}

export {};
