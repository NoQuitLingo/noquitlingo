import type { ContentUploadQueueItem } from "@noquitlingo/shared";

export function getUploadErrorCode(item: ContentUploadQueueItem): string {
  const failure = item.failure;
  const failureCode =
    failure && typeof failure === "object" && "code" in failure
      ? failure.code
      : undefined;
  return typeof failureCode === "string"
    ? failureCode
    : (item.upload?.error?.code ?? "");
}

export function isUnsupportedUploadFormat(code: string): boolean {
  return (
    code === "content_upload.unsupported_format" ||
    code === "content_upload.format_mismatch" ||
    code === "content_upload.unsupported_audio_format"
  );
}
