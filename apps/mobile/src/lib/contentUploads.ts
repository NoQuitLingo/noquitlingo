import type {
  DocumentPickerAsset,
  DocumentPickerOptions,
} from "expo-document-picker";
import {
  CONTENT_UPLOAD_FILE_EXTENSIONS,
  CONTENT_UPLOAD_FORMATS,
  ApiError,
  AuthRuntimeChangedError,
  authService,
  COMIC_CONTENT_UPLOAD_FORMATS,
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
  type FetchImplementation,
} from "@lumoralingo/api";
import type { ContentUploadQueueExecutionOptions } from "@lumoralingo/shared";

import { nativeMultipartFetch } from "./nativeMultipartFetch";

export {
  COMIC_CONTENT_UPLOAD_FORMATS,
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
  ContentUploadStatus,
  ContentUploadWaitOptions,
} from "@lumoralingo/api";

export type MobileContentUploadAsset = Pick<
  DocumentPickerAsset,
  "file" | "mimeType" | "name" | "size" | "uri"
>;

export interface MobileAudiobookUploadSource {
  name: string;
  asset: MobileContentUploadAsset;
  contentKind: "audiobook";
  inputKind: "file" | "zip";
  totalSizeBytes: number;
}

export interface MobileComicUploadSource {
  name: string;
  asset: MobileContentUploadAsset;
  contentKind: "comic";
  inputKind: "file";
  totalSizeBytes: number;
}

export type MobileContentUploadSource =
  | MobileContentUploadAsset
  | MobileAudiobookUploadSource
  | MobileComicUploadSource;

function isSessionSource(
  source: MobileContentUploadSource,
): source is MobileAudiobookUploadSource | MobileComicUploadSource {
  return "contentKind" in source;
}

function sourceAsset(
  source: MobileContentUploadSource,
): MobileContentUploadAsset {
  const asset = isSessionSource(source) ? source.asset : source;
  if (!asset) throw sourceMismatch();
  return asset;
}

type MobileUploadFile = File | import("expo-file-system").File;

async function assetFile(
  asset: MobileContentUploadAsset,
): Promise<MobileUploadFile> {
  if (asset.file) return asset.file;
  const { File: ExpoFile } = await import("expo-file-system");
  return new ExpoFile(asset.uri);
}

function normalizedSize(size: number | null | undefined): number {
  return typeof size === "number" && Number.isFinite(size)
    ? Math.max(0, Math.trunc(size))
    : 0;
}

function declaredAssetSize(asset: MobileContentUploadAsset): number {
  return normalizedSize(asset.size ?? asset.file?.size);
}

async function resolvedAssetSize(
  asset: MobileContentUploadAsset,
  file?: MobileUploadFile,
): Promise<number> {
  const declared = declaredAssetSize(asset);
  if (declared > 0) return declared;
  return normalizedSize((file ?? (await assetFile(asset))).size);
}

export function createMobileContentUploadSource(
  asset: MobileContentUploadAsset,
  destination?: ContentUploadKind,
): MobileContentUploadSource {
  const classification = classifyContentUploadFilename(asset.name, destination);
  if (!classification) throw unsupportedSource();
  if (classification.contentKind === "reading") return asset;
  const common = {
    name: asset.name,
    asset,
    totalSizeBytes: declaredAssetSize(asset),
  };
  return classification.contentKind === "comic"
    ? { ...common, contentKind: "comic", inputKind: "file" }
    : {
        ...common,
        contentKind: "audiobook",
        inputKind: classification.inputKind,
      };
}

// Android document providers may label supported WAV files as audio/x-wav,
// comics as application/x-cbz or application/x-cbr, and ebooks as binary data.
// Filename and server validation still determine the supported format after selection.
export const MOBILE_CONTENT_UPLOAD_PICKER_MEDIA_TYPES = Object.freeze([
  ...CONTENT_UPLOAD_MEDIA_TYPES,
  "audio/x-wav",
  "application/x-cbz",
  "application/x-cbr",
  "application/octet-stream",
]) as readonly string[];

export function getMobileContentUploadPickerOptions(): DocumentPickerOptions {
  return {
    type: [...MOBILE_CONTENT_UPLOAD_PICKER_MEDIA_TYPES],
    // Upload chunks read directly from the picker grant. Avoid duplicating a
    // potentially 2 GiB audiobook in the app cache before transfer starts.
    copyToCacheDirectory: false,
    multiple: true,
  };
}

export async function createMobileContentUploadFormData(
  asset: MobileContentUploadAsset,
): Promise<FormData> {
  const formData = new FormData();
  if (asset.file) {
    formData.append("file", asset.file, asset.name);
  } else {
    // Expo File implements Blob but is not a global Blob instance. Native
    // FormData ignores its third filename argument, leaving a content:// URI's
    // opaque basename as the upload filename. Use the native URI part instead;
    // the transport reads the picker grant without copying/hydrating the file.
    formData.append("file", {
      uri: asset.uri,
      name: asset.name,
      type: asset.mimeType || "application/octet-stream",
    } as unknown as Blob);
  }
  return formData;
}

export async function uploadMobileLearningContent(
  asset: MobileContentUploadAsset,
  options: ContentUploadRequestOptions = {},
): Promise<ContentUpload> {
  return contentUploadsApi.create(
    await createMobileContentUploadFormData(asset),
    asset.file
      ? options
      : { ...options, fetchImplementation: nativeMultipartFetch },
  );
}

export async function uploadMobileLearningContentAndWait(
  asset: MobileContentUploadAsset,
  options: ContentUploadWaitOptions = {},
): Promise<ContentUpload> {
  const accepted = await uploadMobileLearningContent(asset, {
    signal: options.signal,
  });
  return contentUploadsApi.waitForTerminal(accepted, options);
}

const mobileStreamingFetch: FetchImplementation = async (input, init) => {
  const isRuntimeCurrent = authService.captureRuntimeGuard();
  const { fetch } = await import("expo/fetch");
  if (!isRuntimeCurrent()) throw new AuthRuntimeChangedError();
  return fetch(input, init);
};

// The server may advertise a larger maximum. Native hydration is still capped
// locally, independently of the full source size (up to 2 GiB).
const MAX_UPLOAD_READ_BYTES = 4 * 1024 * 1024;

function invalidSessionResponse(): ApiError {
  return new ApiError(502, "The upload response was invalid.", undefined, {
    code: "response.invalid",
    params: Object.freeze({}),
    retryable: true,
  });
}

function abortError(): Error {
  const error = new Error("Request aborted");
  error.name = "AbortError";
  return error;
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

function classifySource(source: MobileContentUploadSource) {
  const classification = classifyContentUploadFilename(
    source.name,
    isSessionSource(source) ? source.contentKind : undefined,
  );
  if (!classification) throw unsupportedSource();
  if (
    isSessionSource(source) &&
    source.inputKind !== classification.inputKind
  ) {
    throw sourceMismatch();
  }
  return classification;
}

function requireMatchingSessionKind(
  source: MobileContentUploadSource,
  session: ContentUploadSession,
): void {
  const classification = classifySource(source);
  if (
    classification.contentKind !== session.content_kind ||
    classification.inputKind !== session.input_kind
  )
    throw sourceMismatch();
}

async function requireMatchingAsset(
  source: MobileContentUploadSource,
  session: ContentUploadSession,
): Promise<{ asset: MobileContentUploadAsset; file: MobileUploadFile }> {
  const asset = sourceAsset(source);
  const file = await assetFile(asset);
  const sizeBytes = await resolvedAssetSize(asset, file);
  const sessionFile = session.files[0];
  if (
    session.files.length !== 1 ||
    !sessionFile ||
    sessionFile.relative_path !== asset.name ||
    sessionFile.size_bytes !== sizeBytes
  ) {
    throw sourceMismatch();
  }
  return { asset, file };
}

async function uploadMobileSessionAndWait(
  source: MobileContentUploadSource,
  options: ContentUploadQueueExecutionOptions = {},
): Promise<ContentUpload> {
  const isRuntimeCurrent = authService.captureRuntimeGuard();
  const assertCurrent = () => {
    if (options.signal?.aborted) throw abortError();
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
    const asset = sourceAsset(source);
    const classification = classifySource(source);
    if (classification.contentKind === "reading") throw unsupportedSource();
    const sizeBytes = await resolvedAssetSize(asset);
    assertCurrent();
    session = await contentUploadsApi.sessions.create(
      {
        content_kind: classification.contentKind,
        input_kind: classification.inputKind,
        name: asset.name,
        files: [{ relative_path: asset.name, size_bytes: sizeBytes }],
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
    const { asset, file } = await requireMatchingAsset(source, session);
    assertCurrent();
    const sessionFile = session.files[0]!;
    let offset = sessionFile.received_size_bytes;
    if (
      !Number.isSafeInteger(session.max_chunk_bytes) ||
      session.max_chunk_bytes <= 0 ||
      !Number.isSafeInteger(sessionFile.size_bytes) ||
      sessionFile.size_bytes <= 0 ||
      !Number.isSafeInteger(offset) ||
      offset < 0 ||
      offset > sessionFile.size_bytes
    ) {
      throw invalidSessionResponse();
    }
    const chunkSize = Math.min(session.max_chunk_bytes, MAX_UPLOAD_READ_BYTES);
    let handle: import("expo-file-system").FileHandle | undefined;
    const assertSize = () => {
      if ((handle ? handle.size : file.size) !== sessionFile.size_bytes) {
        throw sourceMismatch();
      }
    };
    try {
      if (!asset.file) {
        const { FileMode } = await import("expo-file-system");
        assertCurrent();
        handle = (file as import("expo-file-system").File).open(
          FileMode.ReadOnly,
        );
      }
      assertSize();
      options.onPhase?.("uploading");
      while (offset < sessionFile.size_bytes) {
        assertCurrent();
        assertSize();
        const end = Math.min(sessionFile.size_bytes, offset + chunkSize);
        let body: Blob | Uint8Array<ArrayBuffer>;
        if (handle) {
          // Expo File.slice calls bytesSync() for the WHOLE source first.
          // Read the grant through one read-only handle, not a Blob facade.
          handle.offset = offset;
          if (handle.offset !== offset) throw sourceMismatch();
          body = handle.readBytes(end - offset);
          // Android can return an allocated buffer after early EOF; the actual
          // handle position, not just buffer length, proves all bytes were read.
          if (body.byteLength !== end - offset || handle.offset !== end) {
            throw sourceMismatch();
          }
        } else {
          body = file.slice(offset, end);
        }
        assertSize();
        assertCurrent();
        const result = await contentUploadsApi.sessions.appendChunk({
          sessionId: session.session_id,
          fileId: sessionFile.file_id,
          offset,
          body,
          fetchImplementation: mobileStreamingFetch,
          signal: options.signal,
        });
        assertCurrent();
        if (
          result.file_id !== sessionFile.file_id ||
          result.received_size_bytes !== end ||
          result.session_received_size_bytes !== end ||
          result.session_total_size_bytes !== sessionFile.size_bytes
        ) {
          throw invalidSessionResponse();
        }
        offset = end;
        options.onProgress?.(offset, sessionFile.size_bytes);
      }
      assertSize();
    } finally {
      handle?.close();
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

export async function uploadMobileContentSourceAndWait(
  source: MobileContentUploadSource,
  options: ContentUploadQueueExecutionOptions = {},
): Promise<ContentUpload> {
  // Restored finalizing sessions need no picker grant, filename classification or bytes.
  if (options.session) return uploadMobileSessionAndWait(source, options);
  if (classifySource(source).contentKind !== "reading") {
    return uploadMobileSessionAndWait(source, options);
  }
  return uploadMobileLearningContentAndWait(sourceAsset(source), options);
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
