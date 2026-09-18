import type {
  DocumentPickerAsset,
  DocumentPickerOptions,
} from "expo-document-picker";
import {
  CONTENT_UPLOAD_FILE_EXTENSIONS,
  CONTENT_UPLOAD_FORMATS,
  ApiError,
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
  type FetchImplementation,
} from "@lumoralingo/api";
import type { ContentUploadQueueExecutionOptions } from "@lumoralingo/shared";

export {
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

export type MobileContentUploadSource =
  MobileContentUploadAsset | MobileAudiobookUploadSource;

function isAudiobookSource(
  source: MobileContentUploadSource,
): source is MobileAudiobookUploadSource {
  return "contentKind" in source && source.contentKind === "audiobook";
}

function sourceAsset(
  source: MobileContentUploadSource,
): MobileContentUploadAsset {
  return isAudiobookSource(source) ? source.asset : source;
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
): MobileContentUploadSource {
  const classification = classifyContentUploadFilename(asset.name);
  if (classification?.contentKind !== "audiobook") return asset;
  return {
    name: asset.name,
    asset,
    contentKind: "audiobook",
    inputKind: classification.inputKind,
    totalSizeBytes: declaredAssetSize(asset),
  };
}

// Some Android document providers expose ebook files as generic binary data.
export const MOBILE_CONTENT_UPLOAD_PICKER_MEDIA_TYPES = Object.freeze([
  ...CONTENT_UPLOAD_MEDIA_TYPES,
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
  const file = await assetFile(asset);
  const formData = new FormData();
  formData.append("file", file, asset.name);
  return formData;
}

export async function uploadMobileLearningContent(
  asset: MobileContentUploadAsset,
  options: ContentUploadRequestOptions = {},
): Promise<ContentUpload> {
  return contentUploadsApi.create(
    await createMobileContentUploadFormData(asset),
    options,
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
  const { fetch } = await import("expo/fetch");
  return fetch(input, init);
};

function abortError(): Error {
  const error = new Error("Request aborted");
  error.name = "AbortError";
  return error;
}

function sessionFailure(session: ContentUploadSession): ApiError {
  return new ApiError(422, "The audiobook could not be added.", undefined, {
    code: session.error?.code ?? "content_upload.invalid_audiobook_package",
    params: Object.freeze({}),
    retryable: Boolean(session.error?.retryable),
  });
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
    throw new ApiError(
      409,
      "Select the same audiobook file to continue.",
      undefined,
      {
        code: "content_upload.source_mismatch",
        params: Object.freeze({}),
        retryable: false,
      },
    );
  }
  return { asset, file };
}

async function uploadMobileAudiobookAndWait(
  source: MobileContentUploadSource,
  options: ContentUploadQueueExecutionOptions = {},
): Promise<ContentUpload> {
  let session = options.session;
  if (!session) {
    const asset = sourceAsset(source);
    const classification = classifyContentUploadFilename(asset.name);
    if (classification?.contentKind !== "audiobook") {
      throw new ApiError(415, "Choose a supported audiobook file.", undefined, {
        code: "content_upload.unsupported_audio_format",
        params: Object.freeze({}),
        retryable: false,
      });
    }
    const sizeBytes = await resolvedAssetSize(asset);
    session = await contentUploadsApi.sessions.create(
      {
        content_kind: "audiobook",
        input_kind: classification.inputKind,
        name: asset.name,
        files: [{ relative_path: asset.name, size_bytes: sizeBytes }],
      },
      { signal: options.signal },
    );
    options.onSession?.(session);
  }

  if (session.status === "receiving") {
    const { file } = await requireMatchingAsset(source, session);
    const sessionFile = session.files[0]!;
    let offset = sessionFile.received_size_bytes;
    options.onPhase?.("uploading");
    while (offset < sessionFile.size_bytes) {
      if (options.signal?.aborted) throw abortError();
      const end = Math.min(
        sessionFile.size_bytes,
        offset + session.max_chunk_bytes,
      );
      const result = await contentUploadsApi.sessions.appendChunk({
        sessionId: session.session_id,
        fileId: sessionFile.file_id,
        offset,
        body: file.slice(offset, end),
        fetchImplementation: mobileStreamingFetch,
        signal: options.signal,
      });
      offset = result.received_size_bytes;
      options.onProgress?.(
        result.session_received_size_bytes,
        result.session_total_size_bytes,
      );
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

export async function uploadMobileContentSourceAndWait(
  source: MobileContentUploadSource,
  options: ContentUploadQueueExecutionOptions = {},
): Promise<ContentUpload> {
  if (
    options.session ||
    isAudiobookSource(source) ||
    classifyContentUploadFilename(source.name)?.contentKind === "audiobook"
  ) {
    return uploadMobileAudiobookAndWait(source, options);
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
