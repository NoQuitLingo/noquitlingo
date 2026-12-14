export const AUDIO_DOWNLOAD_SCHEMA_VERSION = 1 as const;

export type AudioDownloadSourceType = "podcast" | "audiobook";
export type AudioDownloadStatus =
  "preparing" | "downloading" | "ready" | "failed";

export interface ExplicitDownloadOwnerBinding {
  schema: typeof AUDIO_DOWNLOAD_SCHEMA_VERSION;
  /** Opaque backend/account scope established while that account was verified. */
  ownerScope: string;
  establishedAt: number;
  /** Explicit logout revokes local admission without deleting retained files. */
  admissionRevokedAt?: number | null;
}

export interface OfflineTranscriptSegment {
  startTime: number;
  endTime: number;
  text: string;
}

export interface AudioDownloadRecord {
  schema: typeof AUDIO_DOWNLOAD_SCHEMA_VERSION;
  ownerScope: string;
  sourceType: AudioDownloadSourceType;
  resourceId: string;
  parentId: string;
  title: string;
  parentTitle: string;
  creator?: string | null;
  language?: string | null;
  artworkStorageRef?: string | null;
  storageRef: string;
  /** Locally computed SHA-256 of the completed retained file. */
  mediaRevision: string;
  /** Publisher metadata revision; it does not prove audio/transcript byte equality. */
  sourceRevision?: string | null;
  byteSize: number;
  contentType: string;
  chapterIndex?: number;
  chapterCount?: number;
  chapterDisplayOrder?: number;
  durationSeconds?: number | null;
  startTimeSeconds?: number;
  endTimeSeconds?: number | null;
  /** Next playable stable ID in the retained edition; null means book end. */
  nextTrackId?: string | null;
  transcriptRevision?: string | null;
  transcriptLanguage?: string | null;
  transcript?: OfflineTranscriptSegment[] | null;
  subscribed?: boolean;
  completedAt: number;
}

export interface AudioDownloadTaskState {
  resourceId: string;
  status: Exclude<AudioDownloadStatus, "ready">;
  receivedBytes: number;
  totalBytes: number | null;
  errorCode?: string;
}

export function isExplicitDownloadOwnerBinding(
  value: unknown,
): value is ExplicitDownloadOwnerBinding {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const binding = value as Partial<ExplicitDownloadOwnerBinding>;
  return (
    binding.schema === AUDIO_DOWNLOAD_SCHEMA_VERSION &&
    typeof binding.ownerScope === "string" &&
    binding.ownerScope.length > 0 &&
    typeof binding.establishedAt === "number" &&
    Number.isFinite(binding.establishedAt) &&
    binding.establishedAt > 0 &&
    (binding.admissionRevokedAt == null ||
      (typeof binding.admissionRevokedAt === "number" &&
        Number.isFinite(binding.admissionRevokedAt)))
  );
}

export function isAudioDownloadRecord(
  value: unknown,
): value is AudioDownloadRecord {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Partial<AudioDownloadRecord>;
  return (
    record.schema === AUDIO_DOWNLOAD_SCHEMA_VERSION &&
    typeof record.ownerScope === "string" &&
    record.ownerScope.length > 0 &&
    (record.sourceType === "podcast" || record.sourceType === "audiobook") &&
    typeof record.resourceId === "string" &&
    record.resourceId.length > 0 &&
    typeof record.parentId === "string" &&
    record.parentId.length > 0 &&
    typeof record.title === "string" &&
    typeof record.parentTitle === "string" &&
    typeof record.storageRef === "string" &&
    record.storageRef.length > 0 &&
    typeof record.mediaRevision === "string" &&
    /^[a-f\d]{64}$/i.test(record.mediaRevision) &&
    typeof record.byteSize === "number" &&
    Number.isSafeInteger(record.byteSize) &&
    (record.sourceType === "audiobook"
      ? record.byteSize > 0
      : record.byteSize >= 0) &&
    typeof record.contentType === "string" &&
    typeof record.completedAt === "number" &&
    Number.isFinite(record.completedAt)
  );
}

export function getAudioDownloadCoverage(
  records: readonly AudioDownloadRecord[],
  parentId: string,
  expectedResourceIds: readonly string[],
) {
  const expected = new Set(expectedResourceIds);
  const completed = new Set(
    records
      .filter(
        (record) =>
          record.parentId === parentId && expected.has(record.resourceId),
      )
      .map((record) => record.resourceId),
  );
  return {
    completed: completed.size,
    total: expected.size,
    complete: expected.size > 0 && completed.size === expected.size,
    partial: completed.size > 0 && completed.size < expected.size,
  };
}

export function downloadRecordMatchesRevision(
  record: AudioDownloadRecord | null | undefined,
  mediaRevision: string | null | undefined,
): record is AudioDownloadRecord {
  return Boolean(
    record && mediaRevision && record.mediaRevision === mediaRevision,
  );
}
