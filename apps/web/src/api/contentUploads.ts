import {
  CONTENT_UPLOAD_ACCEPT,
  CONTENT_UPLOAD_FILE_EXTENSIONS,
  CONTENT_UPLOAD_FORMATS,
  CONTENT_UPLOAD_MEDIA_TYPES,
  contentUploadsApi,
  getContentUploadFormatFromFilename,
  isSupportedContentUploadFilename,
  notifyContentUploadBatchCompleted,
  type ContentUpload,
  type ContentUploadListOptions,
  type ContentUploadRequestOptions,
  type ContentUploadWaitOptions,
} from "@lumoralingo/api";

export {
  CONTENT_UPLOAD_ACCEPT,
  CONTENT_UPLOAD_FILE_EXTENSIONS,
  CONTENT_UPLOAD_FORMATS,
  CONTENT_UPLOAD_MEDIA_TYPES,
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
