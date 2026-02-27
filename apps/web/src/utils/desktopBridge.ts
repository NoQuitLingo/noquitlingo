type DialogFilter = {
  name: string;
  extensions: string[];
};

type PickFileRequest = {
  title?: string;
  filters?: DialogFilter[];
};

type OpenFileRequest = {
  title?: string;
  defaultPath?: string;
  filters?: DialogFilter[];
  multiSelections?: boolean;
};

type SaveFileRequest = {
  title?: string;
  defaultFileName?: string;
  filters?: DialogFilter[];
  blob: Blob;
};

export type SaveFileToPathResult = {
  ok: boolean;
  savedPath?: string;
  errorCode?: "invalid_request" | "write_failed";
  errorMessage?: string;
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

type DesktopTaskSummary = {
  running: number;
  failed: number;
};

export type DesktopTaskRecord = {
  id: string;
  title: string;
  category: "download" | "transcript";
  status: "in_progress" | "error" | "done";
  detail?: string;
  updatedAt?: string;
};

type NativePathName =
  | "home"
  | "downloads"
  | "documents"
  | "desktop"
  | "temp"
  | "appData";

type DesktopApi = {
  platform?: string;
  retryLoad?: () => void;
  openExternal?: (url: string) => Promise<boolean>;
  openFileDialog?: (request?: OpenFileRequest) => Promise<string[]>;
  getRuntimeInfo?: () => Promise<{
    platform: string;
    appVersion: string;
    backendMode: string;
    appUrl: string;
    logPath: string;
  }>;
  updateTaskSummary?: (summary: DesktopTaskSummary) => Promise<boolean>;
  upsertTask?: (task: DesktopTaskRecord) => Promise<boolean>;
  removeTask?: (taskId: string) => Promise<boolean>;
  listTasks?: () => Promise<DesktopTaskRecord[]>;
  clearTasks?: () => Promise<boolean>;
  readClipboardText?: () => Promise<string>;
  writeClipboardText?: (value: string) => Promise<boolean>;
  showNotification?: (request: {
    title: string;
    body: string;
  }) => Promise<boolean>;
  openLogDir?: () => Promise<string>;
  openDirectoryDialog?: (request?: {
    title?: string;
    defaultPath?: string;
  }) => Promise<string | null>;
  getSystemPath?: (name: NativePathName) => Promise<string | null>;
  getSettingsSnapshot?: () => Promise<Record<string, unknown> | null>;
  saveSettingsSnapshot?: (
    settings: Record<string, unknown>,
  ) => Promise<boolean>;
  exportDiagnosticsBundle?: () => Promise<string | null>;
  pickFileFromDialog?: (request?: PickFileRequest) => Promise<{
    fileName: string;
    mimeType: string;
    dataBase64: string;
  } | null>;
  saveFileToDialog?: (request: {
    title?: string;
    defaultFileName?: string;
    filters?: DialogFilter[];
    dataBase64: string;
  }) => Promise<boolean>;
  saveFileToPath?: (request: {
    directoryPath: string;
    fileName: string;
    dataBase64: string;
  }) => Promise<SaveFileToPathResult>;
  readTextFile?: (filePath: string) => Promise<string | null>;
  writeTextFile?: (request: {
    filePath: string;
    content: string;
  }) => Promise<boolean>;
  deletePath?: (filePath: string) => Promise<boolean>;
  pathExists?: (filePath: string) => Promise<boolean>;
  statPath?: (filePath: string) => Promise<DesktopPathStat | null>;
  listDirectory?: (directoryPath: string) => Promise<DesktopDirectoryEntry[]>;
  minimizeWindow?: () => Promise<boolean>;
  toggleMaximizeWindow?: () => Promise<boolean>;
  closeWindow?: () => Promise<boolean>;
};

function getDesktopApi() {
  if (typeof window === "undefined") {
    return null;
  }
  const maybeDesktop = (window as Window & { nceDesktop?: DesktopApi })
    .nceDesktop;
  return maybeDesktop ?? null;
}

function base64ToFile(
  dataBase64: string,
  fileName: string,
  mimeType: string,
): File {
  const raw = atob(dataBase64);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return new File([bytes], fileName, {
    type: mimeType || "application/octet-stream",
  });
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

export function isDesktopRuntime(): boolean {
  return Boolean(getDesktopApi());
}

export function retryDesktopLoad(): boolean {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.retryLoad) {
    return false;
  }
  desktopApi.retryLoad();
  return true;
}

export async function openDesktopExternalUrl(url: string): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.openExternal) {
    return false;
  }
  return desktopApi.openExternal(url);
}

export async function openDesktopFileDialog(
  request?: OpenFileRequest,
): Promise<string[]> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.openFileDialog) {
    return [];
  }
  return desktopApi.openFileDialog(request);
}

export async function getDesktopRuntimeInfo() {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.getRuntimeInfo) {
    return null;
  }
  return desktopApi.getRuntimeInfo();
}

export async function updateDesktopTaskSummary(
  summary: DesktopTaskSummary,
): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.updateTaskSummary) {
    return false;
  }
  return desktopApi.updateTaskSummary(summary);
}

export async function upsertDesktopTask(
  task: DesktopTaskRecord,
): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.upsertTask) {
    return false;
  }
  return desktopApi.upsertTask(task);
}

export async function removeDesktopTask(taskId: string): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.removeTask) {
    return false;
  }
  return desktopApi.removeTask(taskId);
}

export async function listDesktopTasks(): Promise<DesktopTaskRecord[]> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.listTasks) {
    return [];
  }
  return desktopApi.listTasks();
}

export async function clearDesktopTasks(): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.clearTasks) {
    return false;
  }
  return desktopApi.clearTasks();
}

export async function readDesktopClipboardText(): Promise<string> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.readClipboardText) {
    return "";
  }
  return desktopApi.readClipboardText();
}

export async function writeDesktopClipboardText(
  value: string,
): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.writeClipboardText) {
    return false;
  }
  return desktopApi.writeClipboardText(value);
}

export async function showDesktopNotification(
  title: string,
  body: string,
): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.showNotification) {
    return false;
  }
  return desktopApi.showNotification({ title, body });
}

export async function openDesktopLogDirectory(): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.openLogDir) {
    return false;
  }
  await desktopApi.openLogDir();
  return true;
}

export async function pickDesktopDirectory(
  title = "Select directory",
): Promise<string | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.openDirectoryDialog) {
    return null;
  }

  return desktopApi.openDirectoryDialog({ title });
}

export async function getDesktopSystemPath(
  name: NativePathName,
): Promise<string | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.getSystemPath) {
    return null;
  }
  return desktopApi.getSystemPath(name);
}

export async function loadDesktopSettingsSnapshot(): Promise<Record<
  string,
  unknown
> | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.getSettingsSnapshot) {
    return null;
  }
  return desktopApi.getSettingsSnapshot();
}

export async function saveDesktopSettingsSnapshot(
  settings: Record<string, unknown>,
): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.saveSettingsSnapshot) {
    return false;
  }
  return desktopApi.saveSettingsSnapshot(settings);
}

export async function exportDesktopDiagnosticsBundle(): Promise<string | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.exportDiagnosticsBundle) {
    return null;
  }
  return desktopApi.exportDiagnosticsBundle();
}

export async function pickFileFromDesktopDialog(
  request: PickFileRequest,
): Promise<File | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.pickFileFromDialog) {
    return null;
  }

  const picked = await desktopApi.pickFileFromDialog(request);
  if (!picked) {
    return null;
  }

  return base64ToFile(picked.dataBase64, picked.fileName, picked.mimeType);
}

export async function saveBlobWithDesktopDialog(
  request: SaveFileRequest,
): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.saveFileToDialog) {
    return false;
  }

  const bytes = new Uint8Array(await request.blob.arrayBuffer());
  const dataBase64 = bytesToBase64(bytes);

  return desktopApi.saveFileToDialog({
    title: request.title,
    defaultFileName: request.defaultFileName,
    filters: request.filters,
    dataBase64,
  });
}

export async function saveBlobToDesktopPath(
  directoryPath: string,
  fileName: string,
  blob: Blob,
): Promise<SaveFileToPathResult> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.saveFileToPath) {
    return {
      ok: false,
      errorCode: "write_failed",
      errorMessage: "Desktop runtime unavailable.",
    };
  }

  const bytes = new Uint8Array(await blob.arrayBuffer());
  const dataBase64 = bytesToBase64(bytes);
  return desktopApi.saveFileToPath({ directoryPath, fileName, dataBase64 });
}

export async function readDesktopTextFile(
  filePath: string,
): Promise<string | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.readTextFile) {
    return null;
  }
  return desktopApi.readTextFile(filePath);
}

export async function writeDesktopTextFile(
  filePath: string,
  content: string,
): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.writeTextFile) {
    return false;
  }
  return desktopApi.writeTextFile({ filePath, content });
}

export async function deleteDesktopPath(filePath: string): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.deletePath) {
    return false;
  }
  return desktopApi.deletePath(filePath);
}

export async function desktopPathExists(filePath: string): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.pathExists) {
    return false;
  }
  return desktopApi.pathExists(filePath);
}

export async function statDesktopPath(
  filePath: string,
): Promise<DesktopPathStat | null> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.statPath) {
    return null;
  }
  return desktopApi.statPath(filePath);
}

export async function listDesktopDirectory(
  directoryPath: string,
): Promise<DesktopDirectoryEntry[]> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.listDirectory) {
    return [];
  }
  return desktopApi.listDirectory(directoryPath);
}

export async function minimizeDesktopWindow(): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.minimizeWindow) {
    return false;
  }
  return desktopApi.minimizeWindow();
}

export async function toggleDesktopMaximizeWindow(): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.toggleMaximizeWindow) {
    return false;
  }
  return desktopApi.toggleMaximizeWindow();
}

export async function closeDesktopWindow(): Promise<boolean> {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.closeWindow) {
    return false;
  }
  return desktopApi.closeWindow();
}
