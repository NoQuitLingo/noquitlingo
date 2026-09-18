import type {
  DocumentPickerAsset,
  DocumentPickerOptions,
} from "expo-document-picker";
import { File as ExpoFile } from "expo-file-system";
import {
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

export type MobileContentUploadAsset = Pick<
  DocumentPickerAsset,
  "file" | "mimeType" | "name" | "size" | "uri"
>;

// Some Android document providers expose ebook files as generic binary data.
export const MOBILE_CONTENT_UPLOAD_PICKER_MEDIA_TYPES = Object.freeze([
  ...CONTENT_UPLOAD_MEDIA_TYPES,
  "application/octet-stream",
]) as readonly string[];

export function getMobileContentUploadPickerOptions(): DocumentPickerOptions {
  return {
    type: [...MOBILE_CONTENT_UPLOAD_PICKER_MEDIA_TYPES],
    copyToCacheDirectory: true,
    multiple: true,
  };
}

export function createMobileContentUploadFormData(
  asset: MobileContentUploadAsset,
): FormData {
  const file = asset.file ?? new ExpoFile(asset.uri);
  const formData = new FormData();
  formData.append("file", file, asset.name);
  return formData;
}

export function uploadMobileLearningContent(
  asset: MobileContentUploadAsset,
  options: ContentUploadRequestOptions = {},
): Promise<ContentUpload> {
  return contentUploadsApi.create(
    createMobileContentUploadFormData(asset),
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
