import {
  ApiError,
  AuthRuntimeChangedError,
  authService,
  COMIC_CONTENT_UPLOAD_FORMATS,
  CONTENT_UPLOAD_ACCEPT,
  CONTENT_UPLOAD_FILE_EXTENSIONS,
  CONTENT_UPLOAD_FORMATS,
  CONTENT_UPLOAD_MEDIA_TYPES,
  classifyContentUploadFilename,
  contentUploadsApi,
  getContentUploadDestinations,
  getContentUploadFormatFromFilename,
  isSupportedContentUploadFilename,
  notifyContentUploadBatchCompleted,
  type ContentUpload,
  type ContentUploadKind,
  type ContentUploadListOptions,
  type ContentUploadRequestOptions,
  type ContentUploadSession,
  type ContentUploadWaitOptions,
} from "@lumoralingo/api";
import type { ContentUploadQueueExecutionOptions } from "@lumoralingo/shared";

export {
  COMIC_CONTENT_UPLOAD_FORMATS,
  CONTENT_UPLOAD_ACCEPT,
  CONTENT_UPLOAD_FILE_EXTENSIONS,
  CONTENT_UPLOAD_FORMATS,
  CONTENT_UPLOAD_MEDIA_TYPES,
  classifyContentUploadFilename,
  getContentUploadDestinations,
  getContentUploadFormatFromFilename,
  isSupportedContentUploadFilename,
  notifyContentUploadBatchCompleted,
};
export type {
  ContentUpload,
  ContentUploadFormat,
  ContentUploadKind,
  ContentUploadList,
  ContentUploadListOptions,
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

export interface WebComicFileSource {
  name: string;
  file: File;
  contentKind: "comic";
  inputKind: "file";
  totalSizeBytes: number;
}

export type WebContentUploadSource =
  File | WebAudiobookFileSource | WebAudiobookFolderSource | WebComicFileSource;

function isFolderSource(
  source: WebContentUploadSource,
): source is WebAudiobookFolderSource {
  return !(source instanceof File) && source.inputKind === "folder";
}

export function createWebContentUploadSource(
  file: File,
  destination?: ContentUploadKind,
): WebContentUploadSource {
  const classification = classifyContentUploadFilename(file.name, destination);
  if (!classification) throw unsupportedSource();
  if (classification.contentKind === "reading") return file;
  const common = { name: file.name, file, totalSizeBytes: file.size };
  return classification.contentKind === "comic"
    ? { ...common, contentKind: "comic", inputKind: "file" }
    : {
        ...common,
        contentKind: "audiobook",
        inputKind: classification.inputKind,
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
  return new ApiError(422, "The content could not be added.", undefined, {
    code: session.error?.code ?? "content_upload.session_failed",
    params: Object.freeze({}),
    retryable: Boolean(session.error?.retryable),
  });
}

function unsupportedSource(): ApiError {
  return new ApiError(
    415,
    "Choose a supported file for this destination.",
    undefined,
    {
      code: "content_upload.unsupported_format",
      params: Object.freeze({}),
      retryable: false,
    },
  );
}

function sourceMismatch(): ApiError {
  return new ApiError(
    409,
    "Select the same source and destination to continue.",
    undefined,
    {
      code: "content_upload.source_mismatch",
      params: Object.freeze({}),
      retryable: false,
    },
  );
}

function classifySource(source: WebContentUploadSource) {
  if (isFolderSource(source)) {
    if (source.contentKind !== "audiobook") throw sourceMismatch();
    return { contentKind: "audiobook", inputKind: "folder" } as const;
  }
  const classification = classifyContentUploadFilename(
    source.name,
    source instanceof File ? undefined : source.contentKind,
  );
  if (!classification) throw unsupportedSource();
  if (
    !(source instanceof File) &&
    source.inputKind !== classification.inputKind
  ) {
    throw sourceMismatch();
  }
  return classification;
}

function requireMatchingSessionKind(
  source: WebContentUploadSource,
  session: ContentUploadSession,
): void {
  const classification = classifySource(source);
  if (
    classification.contentKind !== session.content_kind ||
    classification.inputKind !== session.input_kind
  )
    throw sourceMismatch();
}

function sourceFiles(source: WebContentUploadSource): Array<{
  relativePath: string;
  file: File;
}> {
  if (isFolderSource(source)) {
    if (!Array.isArray(source.files)) throw sourceMismatch();
    return source.files.map((file) => ({
      relativePath: folderRelativePath(file),
      file,
    }));
  }
  const file = source instanceof File ? source : source.file;
  if (!(file instanceof File)) throw sourceMismatch();
  return [{ relativePath: file.name, file }];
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
    byPath.size === selected.length &&
    selected.length === session.files.length &&
    session.files.every(
      (item) => byPath.get(item.relative_path)?.size === item.size_bytes,
    );
  if (!matches) throw sourceMismatch();
  return byPath;
}

async function uploadSessionAndWait(
  source: WebContentUploadSource,
  options: ContentUploadQueueExecutionOptions = {},
): Promise<ContentUpload> {
  const isRuntimeCurrent = authService.captureRuntimeGuard();
  const assertCurrent = () => {
    options.signal?.throwIfAborted();
    if (!isRuntimeCurrent()) throw new AuthRuntimeChangedError();
  };
  assertCurrent();
  let session = options.session;
  if (session?.status === "receiving") {
    requireMatchingSessionKind(source, session);
    // Pause may race a committed chunk. Resume only from authoritative offsets.
    session = await contentUploadsApi.sessions.get(session.session_id, {
      signal: options.signal,
    });
    assertCurrent();
  }
  if (!session) {
    const classification = classifySource(source);
    if (classification.contentKind === "reading") throw unsupportedSource();
    const files = sourceFiles(source);
    session = await contentUploadsApi.sessions.create(
      {
        content_kind: classification.contentKind,
        input_kind: classification.inputKind,
        name: source.name,
        files: files.map((item) => ({
          relative_path: item.relativePath,
          size_bytes: item.file.size,
        })),
      },
      { signal: options.signal },
    );
    assertCurrent();
    requireMatchingSessionKind(source, session);
    options.onSession?.(session);
  }

  assertCurrent();
  if (session.status === "receiving") {
    requireMatchingSessionKind(source, session);
    const selectedByPath = requireMatchingSessionFiles(source, session);
    options.onPhase?.("uploading");
    for (const sessionFile of [...session.files].sort(
      (left, right) => left.ordinal - right.ordinal,
    )) {
      const file = selectedByPath.get(sessionFile.relative_path)!;
      let offset = sessionFile.received_size_bytes;
      while (offset < sessionFile.size_bytes) {
        assertCurrent();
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
        assertCurrent();
        offset = result.received_size_bytes;
        options.onProgress?.(
          result.session_received_size_bytes,
          result.session_total_size_bytes,
        );
      }
    }
    assertCurrent();
    session = await contentUploadsApi.sessions.complete(session.session_id, {
      signal: options.signal,
    });
    assertCurrent();
    options.onSession?.(session);
  }

  assertCurrent();
  if (["failed", "canceled", "expired"].includes(session.status)) {
    throw sessionFailure(session);
  }
  options.onPhase?.(
    session.status === "linked" && session.upload?.status === "indexing"
      ? "indexing"
      : "checking",
  );
  assertCurrent();
  const terminal = await contentUploadsApi.sessions.waitForTerminal(session, {
    signal: options.signal,
    pollIntervalMs: options.pollIntervalMs,
    timeoutMs: options.timeoutMs,
    mutationNotification: options.mutationNotification,
    onUpdate: (next) => {
      assertCurrent();
      options.onSession?.(next);
      assertCurrent();
      if (next.status === "finalizing") options.onPhase?.("checking");
      if (next.upload?.status === "indexing") options.onPhase?.("indexing");
    },
  });
  assertCurrent();
  if (!terminal.upload) throw sessionFailure(terminal);
  return terminal.upload;
}

export async function uploadWebContentSourceAndWait(
  source: WebContentUploadSource,
  options: ContentUploadQueueExecutionOptions = {},
): Promise<ContentUpload> {
  // Restored finalizing sessions need no picker grant, filename classification or bytes.
  if (options.session) return uploadSessionAndWait(source, options);
  const classification = classifySource(source);
  if (classification.contentKind !== "reading") {
    return uploadSessionAndWait(source, options);
  }
  if (!(source instanceof File)) throw sourceMismatch();
  return uploadLearningContentFileAndWait(source, options);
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

export function waitForTerminalContentUpload(
  uploadOrId: ContentUpload | string,
  options?: ContentUploadWaitOptions,
) {
  return contentUploadsApi.waitForTerminal(uploadOrId, options);
}
