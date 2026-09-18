import {
  ApiError,
  CONTENT_UPLOAD_ACCEPT,
  CONTENT_UPLOAD_FILE_EXTENSIONS,
  CONTENT_UPLOAD_FORMATS,
  CONTENT_UPLOAD_MEDIA_TYPES,
  classifyContentUploadFilename,
  contentUploadsApi,
  getContentUploadFormatFromFilename,
  isSupportedContentUploadFilename,
  notifyContentUploadBatchCompleted,
  type ContentUpload,
  type ContentUploadListOptions,
  type ContentUploadRequestOptions,
  type ContentUploadSession,
  type ContentUploadWaitOptions,
} from "@lumoralingo/api";
import type { ContentUploadQueueExecutionOptions } from "@lumoralingo/shared";

export {
  CONTENT_UPLOAD_ACCEPT,
  CONTENT_UPLOAD_FILE_EXTENSIONS,
  CONTENT_UPLOAD_FORMATS,
  CONTENT_UPLOAD_MEDIA_TYPES,
  classifyContentUploadFilename,
  getContentUploadFormatFromFilename,
  isSupportedContentUploadFilename,
  notifyContentUploadBatchCompleted,
};
export type {
  ContentUpload,
  ContentUploadFormat,
  ContentUploadList,
  ContentUploadListOptions,
  ContentUploadRemoval,
  ContentUploadRequestOptions,
  ContentUploadSession,
  ContentUploadStatus,
  ContentUploadWaitOptions,
} from "@lumoralingo/api";

export interface WebAudiobookFileSource {
  name: string;
  file: File;
  contentKind: "audiobook";
  inputKind: "file" | "zip";
  totalSizeBytes: number;
}

export interface WebAudiobookFolderSource {
  name: string;
  files: readonly File[];
  contentKind: "audiobook";
  inputKind: "folder";
  totalSizeBytes: number;
}

export type WebContentUploadSource =
  File | WebAudiobookFileSource | WebAudiobookFolderSource;

function isFolderSource(
  source: WebContentUploadSource,
): source is WebAudiobookFolderSource {
  return !(source instanceof File) && source.inputKind === "folder";
}

function isAudiobookFileSource(
  source: WebContentUploadSource,
): source is WebAudiobookFileSource {
  return !(source instanceof File) && source.inputKind !== "folder";
}

export function createWebContentUploadSource(
  file: File,
): WebContentUploadSource {
  const classification = classifyContentUploadFilename(file.name);
  if (classification?.contentKind !== "audiobook") return file;
  return {
    name: file.name,
    file,
    contentKind: "audiobook",
    inputKind: classification.inputKind,
    totalSizeBytes: file.size,
  };
}

function folderRelativePath(file: File): string {
  const candidate = file.webkitRelativePath?.replaceAll("\\", "/");
  if (!candidate) return file.name;
  const parts = candidate.split("/").filter(Boolean);
  return parts.length > 1 ? parts.slice(1).join("/") : file.name;
}

export function createWebAudiobookFolderSource(
  files: readonly File[],
): WebAudiobookFolderSource | null {
  if (files.length === 0) return null;
  const firstPath = files[0]?.webkitRelativePath?.replaceAll("\\", "/") ?? "";
  const name = firstPath.split("/").filter(Boolean)[0] || "Audiobook";
  return {
    name,
    files: [...files],
    contentKind: "audiobook",
    inputKind: "folder",
    totalSizeBytes: files.reduce((total, file) => total + file.size, 0),
  };
}

export function createWebContentUploadFormData(file: File): FormData {
  const formData = new FormData();
  formData.append("file", file, file.name);
  return formData;
}

export function uploadLearningContentFile(
  file: File,
  options: ContentUploadRequestOptions = {},
): Promise<ContentUpload> {
  return contentUploadsApi.create(
    createWebContentUploadFormData(file),
    options,
  );
}

export async function uploadLearningContentFileAndWait(
  file: File,
  options: ContentUploadWaitOptions = {},
): Promise<ContentUpload> {
  const accepted = await uploadLearningContentFile(file, {
    signal: options.signal,
  });
  return contentUploadsApi.waitForTerminal(accepted, options);
}

function sessionFailure(session: ContentUploadSession): ApiError {
  return new ApiError(422, "The audiobook could not be added.", undefined, {
    code: session.error?.code ?? "content_upload.invalid_audiobook_package",
    params: Object.freeze({}),
    retryable: Boolean(session.error?.retryable),
  });
}

function sourceFiles(source: WebContentUploadSource): Array<{
  relativePath: string;
  file: File;
}> {
  if (isFolderSource(source)) {
    return source.files.map((file) => ({
      relativePath: folderRelativePath(file),
      file,
    }));
  }
  const file = isAudiobookFileSource(source) ? source.file : source;
  return [{ relativePath: source.name, file }];
}

function requireMatchingSessionFiles(
  source: WebContentUploadSource,
  session: ContentUploadSession,
): Map<string, File> {
  const selected = sourceFiles(source);
  const byPath = new Map(
    selected.map((item) => [item.relativePath, item.file]),
  );
  const matches =
    selected.length === session.files.length &&
    session.files.every(
      (item) => byPath.get(item.relative_path)?.size === item.size_bytes,
    );
  if (!matches) {
    throw new ApiError(
      409,
      "Select the same audiobook files to continue.",
      undefined,
      {
        code: "content_upload.source_mismatch",
        params: Object.freeze({}),
        retryable: false,
      },
    );
  }
  return byPath;
}

async function uploadAudiobookSessionAndWait(
  source: WebContentUploadSource,
  options: ContentUploadQueueExecutionOptions = {},
): Promise<ContentUpload> {
  const classification = isFolderSource(source)
    ? null
    : classifyContentUploadFilename(source.name);
  if (!isFolderSource(source) && classification?.contentKind !== "audiobook") {
    throw new ApiError(415, "Choose a supported audiobook file.", undefined, {
      code: "content_upload.unsupported_audio_format",
      params: Object.freeze({}),
      retryable: false,
    });
  }

  let session = options.session;
  if (!session) {
    const files = sourceFiles(source);
    session = await contentUploadsApi.sessions.create(
      {
        content_kind: "audiobook",
        input_kind: isFolderSource(source)
          ? "folder"
          : classification?.inputKind === "zip"
            ? "zip"
            : "file",
        name: source.name,
        files: files.map((item) => ({
          relative_path: item.relativePath,
          size_bytes: item.file.size,
        })),
      },
      { signal: options.signal },
    );
    options.onSession?.(session);
  }

  if (session.status === "receiving") {
    const selectedByPath = requireMatchingSessionFiles(source, session);
    options.onPhase?.("uploading");
    for (const sessionFile of [...session.files].sort(
      (left, right) => left.ordinal - right.ordinal,
    )) {
      const file = selectedByPath.get(sessionFile.relative_path)!;
      let offset = sessionFile.received_size_bytes;
      while (offset < sessionFile.size_bytes) {
        options.signal?.throwIfAborted();
        const end = Math.min(
          sessionFile.size_bytes,
          offset + session.max_chunk_bytes,
        );
        const result = await contentUploadsApi.sessions.appendChunk({
          sessionId: session.session_id,
          fileId: sessionFile.file_id,
          offset,
          body: file.slice(offset, end),
          signal: options.signal,
        });
        offset = result.received_size_bytes;
        options.onProgress?.(
          result.session_received_size_bytes,
          result.session_total_size_bytes,
        );
      }
    }
    session = await contentUploadsApi.sessions.complete(session.session_id, {
      signal: options.signal,
    });
    options.onSession?.(session);
  }

  if (["failed", "canceled", "expired"].includes(session.status)) {
    throw sessionFailure(session);
  }
  options.onPhase?.(
    session.status === "linked" && session.upload?.status === "indexing"
      ? "indexing"
      : "checking",
  );
  const terminal = await contentUploadsApi.sessions.waitForTerminal(session, {
    signal: options.signal,
    pollIntervalMs: options.pollIntervalMs,
    timeoutMs: options.timeoutMs,
    mutationNotification: options.mutationNotification,
    onUpdate: (next) => {
      options.onSession?.(next);
      if (next.status === "finalizing") options.onPhase?.("checking");
      if (next.upload?.status === "indexing") options.onPhase?.("indexing");
    },
  });
  if (!terminal.upload) throw sessionFailure(terminal);
  return terminal.upload;
}

export async function uploadWebContentSourceAndWait(
  source: WebContentUploadSource,
  options: ContentUploadQueueExecutionOptions = {},
): Promise<ContentUpload> {
  if (options.session || isFolderSource(source)) {
    return uploadAudiobookSessionAndWait(source, options);
  }
  const classification = classifyContentUploadFilename(source.name);
  if (classification?.contentKind === "audiobook") {
    return uploadAudiobookSessionAndWait(source, options);
  }
  return uploadLearningContentFileAndWait(
    isAudiobookFileSource(source) ? source.file : source,
    options,
  );
}

export function listActiveContentUploadSessions(
  options?: Parameters<typeof contentUploadsApi.sessions.list>[0],
) {
  return contentUploadsApi.sessions.list(options);
}

export function cancelContentUploadSession(
  session: ContentUploadSession,
  options?: ContentUploadRequestOptions,
) {
  return contentUploadsApi.sessions.cancel(session.session_id, options);
}

export function getContentUpload(
  uploadId: string,
  options?: ContentUploadRequestOptions,
) {
  return contentUploadsApi.get(uploadId, options);
}

export function listContentUploads(options?: ContentUploadListOptions) {
  return contentUploadsApi.list(options);
}

export function removeContentUploadAsset(
  assetId: string,
  options?: ContentUploadRequestOptions,
) {
  return contentUploadsApi.remove(assetId, options);
}

export function waitForTerminalContentUpload(
  uploadOrId: ContentUpload | string,
  options?: ContentUploadWaitOptions,
) {
  return contentUploadsApi.waitForTerminal(uploadOrId, options);
}
