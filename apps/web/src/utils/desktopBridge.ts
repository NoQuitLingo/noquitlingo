type DialogFilter = {
  name: string;
  extensions: string[];
};

type PickFileRequest = {
  title?: string;
  filters?: DialogFilter[];
};

type SaveFileRequest = {
  title?: string;
  defaultFileName?: string;
  filters?: DialogFilter[];
  blob: Blob;
};

type DesktopApi = {
  getRuntimeInfo?: () => Promise<{
    platform: string;
    appVersion: string;
    backendMode: string;
    appUrl: string;
    logPath: string;
  }>;
  showNotification?: (request: {
    title: string;
    body: string;
  }) => Promise<boolean>;
  openLogDir?: () => Promise<string>;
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

export async function getDesktopRuntimeInfo() {
  const desktopApi = getDesktopApi();
  if (!desktopApi?.getRuntimeInfo) {
    return null;
  }
  return desktopApi.getRuntimeInfo();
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
