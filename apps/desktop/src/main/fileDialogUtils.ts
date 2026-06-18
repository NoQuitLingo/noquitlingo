import { existsSync } from "node:fs";
import { join } from "node:path";
import type {
  DialogFileFilter,
  OpenDirectoryDialogRequest,
  OpenFileDialogRequest,
  PickFileDialogRequest,
  CancelPodcastEpisodeDownloadToPathRequest,
  DownloadPodcastEpisodeToPathRequest,
  SaveFileDialogRequest,
  SaveFileToPathRequest,
  WriteTextFileRequest,
} from "../shared/ipc";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function sanitizeFileFilters(filters: unknown): DialogFileFilter[] | undefined {
  if (!Array.isArray(filters)) {
    return undefined;
  }

  const valid: DialogFileFilter[] = [];
  for (const filter of filters) {
    if (!isRecord(filter)) {
      continue;
    }

    const name = typeof filter.name === "string" ? filter.name.trim() : "";
    const extensions = Array.isArray(filter.extensions)
      ? filter.extensions
          .filter((item): item is string => typeof item === "string")
          .map((item) => item.trim().replace(/^\./, ""))
          .filter((item) => item.length > 0)
      : [];

    if (!name || extensions.length === 0) {
      continue;
    }

    valid.push({ name, extensions });
  }

  return valid.length > 0 ? valid : undefined;
}

export function sanitizeOpenFileDialogRequest(
  raw: unknown,
): OpenFileDialogRequest {
  if (!isRecord(raw)) {
    return {};
  }

  return {
    title: typeof raw.title === "string" ? raw.title : undefined,
    defaultPath:
      typeof raw.defaultPath === "string" ? raw.defaultPath : undefined,
    multiSelections: raw.multiSelections === true,
    filters: sanitizeFileFilters(raw.filters),
  };
}

export function sanitizeOpenDirectoryDialogRequest(
  raw: unknown,
): OpenDirectoryDialogRequest {
  if (!isRecord(raw)) {
    return {};
  }

  return {
    title: typeof raw.title === "string" ? raw.title : undefined,
    defaultPath:
      typeof raw.defaultPath === "string" ? raw.defaultPath : undefined,
  };
}

export function sanitizePickFileDialogRequest(
  raw: unknown,
): PickFileDialogRequest {
  if (!isRecord(raw)) {
    return {};
  }

  return {
    title: typeof raw.title === "string" ? raw.title : undefined,
    defaultPath:
      typeof raw.defaultPath === "string" ? raw.defaultPath : undefined,
    filters: sanitizeFileFilters(raw.filters),
  };
}

export function sanitizeSaveFileDialogRequest(
  raw: unknown,
): SaveFileDialogRequest | null {
  if (!isRecord(raw)) {
    return null;
  }

  const dataBase64 =
    typeof raw.dataBase64 === "string" ? raw.dataBase64.trim() : "";
  if (!dataBase64) {
    return null;
  }

  return {
    title: typeof raw.title === "string" ? raw.title : undefined,
    defaultPath:
      typeof raw.defaultPath === "string" ? raw.defaultPath : undefined,
    defaultFileName:
      typeof raw.defaultFileName === "string" ? raw.defaultFileName : undefined,
    filters: sanitizeFileFilters(raw.filters),
    dataBase64,
  };
}

export function sanitizeSaveFileToPathRequest(
  raw: unknown,
): SaveFileToPathRequest | null {
  if (!isRecord(raw)) {
    return null;
  }

  const directoryPath =
    typeof raw.directoryPath === "string" ? raw.directoryPath.trim() : "";
  const fileName = typeof raw.fileName === "string" ? raw.fileName.trim() : "";
  const dataBase64 =
    typeof raw.dataBase64 === "string" ? raw.dataBase64.trim() : "";

  if (!directoryPath || !fileName || !dataBase64) {
    return null;
  }

  return {
    directoryPath,
    fileName,
    dataBase64,
  };
}

function sanitizeTransferId(raw: unknown): string {
  const transferId = typeof raw === "string" ? raw.trim() : "";
  return /^[A-Za-z0-9_-]{1,120}$/.test(transferId) ? transferId : "";
}

function sanitizeDownloadHeaders(
  raw: unknown,
): Record<string, string> | undefined {
  if (!isRecord(raw)) {
    return undefined;
  }

  const headers: Record<string, string> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof value !== "string") {
      continue;
    }
    const headerName = key.trim();
    const headerValue = value.trim();
    if (
      !headerName ||
      !headerValue ||
      /[\r\n]/.test(headerName + headerValue)
    ) {
      continue;
    }
    headers[headerName] = headerValue;
  }

  return Object.keys(headers).length > 0 ? headers : undefined;
}

export function sanitizeDownloadPodcastEpisodeToPathRequest(
  raw: unknown,
): DownloadPodcastEpisodeToPathRequest | null {
  if (!isRecord(raw)) {
    return null;
  }

  const transferId = sanitizeTransferId(raw.transferId);
  const url = typeof raw.url === "string" ? raw.url.trim() : "";
  const directoryPath =
    typeof raw.directoryPath === "string" ? raw.directoryPath.trim() : "";
  const fileName = typeof raw.fileName === "string" ? raw.fileName.trim() : "";

  if (!transferId || !url || !directoryPath || !fileName) {
    return null;
  }

  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return null;
    }
  } catch {
    return null;
  }

  return {
    transferId,
    url,
    directoryPath,
    fileName,
    headers: sanitizeDownloadHeaders(raw.headers),
  };
}

export function sanitizeCancelPodcastEpisodeDownloadToPathRequest(
  raw: unknown,
): CancelPodcastEpisodeDownloadToPathRequest | null {
  if (!isRecord(raw)) {
    return null;
  }

  const transferId = sanitizeTransferId(raw.transferId);
  return transferId ? { transferId } : null;
}

export function sanitizeWriteTextFileRequest(
  raw: unknown,
): WriteTextFileRequest | null {
  if (!isRecord(raw)) {
    return null;
  }

  const filePath = typeof raw.filePath === "string" ? raw.filePath.trim() : "";
  const content = typeof raw.content === "string" ? raw.content : "";

  if (!filePath) {
    return null;
  }

  return { filePath, content };
}

function createSafeFileName(fileName: string): string {
  return fileName
    .replace(/[\\/:*?"<>|]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function splitFileName(fileName: string): { base: string; ext: string } {
  const idx = fileName.lastIndexOf(".");
  if (idx <= 0 || idx === fileName.length - 1) {
    return { base: fileName, ext: "" };
  }
  return {
    base: fileName.slice(0, idx),
    ext: fileName.slice(idx),
  };
}

export function resolveUniqueFilePath(
  directoryPath: string,
  fileName: string,
): string {
  const sanitized = createSafeFileName(fileName) || "export.bin";
  const { base, ext } = splitFileName(sanitized);
  let attempt = 0;

  while (attempt < 10000) {
    const candidateName =
      attempt === 0 ? `${base}${ext}` : `${base} (${attempt})${ext}`;
    const candidatePath = join(directoryPath, candidateName);
    if (!existsSync(candidatePath)) {
      return candidatePath;
    }
    attempt += 1;
  }

  return join(directoryPath, `${base}-${Date.now()}${ext}`);
}
