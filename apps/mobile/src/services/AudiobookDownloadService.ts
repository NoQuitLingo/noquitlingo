import { bytesToHex } from "@noble/hashes/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  createDownloadResumable,
  deleteAsync,
  documentDirectory,
  downloadAsync,
  EncodingType,
  getFreeDiskStorageAsync,
  getInfoAsync,
  makeDirectoryAsync,
  moveAsync,
  readAsStringAsync,
  writeAsStringAsync,
  type DownloadProgressData,
  type DownloadResumable,
} from "expo-file-system/legacy";
import {
  audiobookApi,
  authService,
  type AudiobookBook,
  type AudiobookChapter,
} from "@lumoralingo/api";
import {
  AUDIO_DOWNLOAD_SCHEMA_VERSION,
  audiobookDownloadChapterMetadata,
  acceptServerAudiobookProgress,
  acceptAudiobookStudyServerSnapshot,
  acknowledgeLocalAudiobookProgress,
  acknowledgeAudiobookStudyMutation,
  buildAudiobookStudyScopeId,
  conflictLocalAudiobookProgress,
  createLocalAudiobookProgressMutation,
  isAudioDownloadRecord,
  isLocalAudiobookProgressRecord,
  isLocalAudiobookStudyDocument,
  stageAudiobookStudyMutation,
  type AudioDownloadRecord,
  type AudioDownloadTaskState,
  type AudiobookProgressOrigin,
  type AudiobookProgressSnapshot,
  type AudiobookStudyCollections,
  type AudiobookStudyIdentity,
  type AudiobookStudyServerSnapshot,
  type ExplicitDownloadOwnerBinding,
  type LocalAudiobookProgressRecord,
  type LocalAudiobookStudyDocument,
} from "@lumoralingo/shared";
import {
  removeAudiobookBackgroundTask,
  upsertAudiobookBackgroundTask,
} from "@lumoralingo/shared/current-activity";

import { getActiveMobilePersistenceScope } from "../lib/persistenceScope";
import { getApiBaseUrl } from "../lib/platform-init";
import { reportMobileActionFailure } from "../utils/mobileActionFailure";

function rootPath(): string {
  if (!documentDirectory) {
    throw new Error("Audiobook storage is unavailable");
  }
  return `${documentDirectory}audiobooks/`;
}
const MAX_AUDIO_BYTES = 2 * 1024 * 1024 * 1024;
const HASH_CHUNK_BYTES = 512 * 1024;
const INDEX_FILENAME = "index-v1.json";
const BINDING_FILENAME = "binding-v1.json";
const PROGRESS_FILENAME = "progress-v1.json";
const LEARNING_FILENAME = "learning-v1.json";

export interface MobileAudiobookDownloadInput {
  book: AudiobookBook;
  chapter: AudiobookChapter;
  onProgress?: (task: AudioDownloadTaskState) => void;
}

const listeners = new Set<() => void>();
interface ActiveDownload {
  resumable?: DownloadResumable;
}
const activeDownloads = new Map<string, ActiveDownload>();
const indexWrites = new Map<string, Promise<unknown>>();
const progressWrites = new Map<string, Promise<unknown>>();
const learningWrites = new Map<string, Promise<unknown>>();

function emitChanged() {
  listeners.forEach((listener) => listener());
}

export function subscribeMobileAudiobookDownloads(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function digestText(value: string): string {
  return bytesToHex(sha256(new TextEncoder().encode(value))).slice(0, 32);
}

function scopeRoot(scopeId: string) {
  return `${rootPath()}${digestText(scopeId)}/`;
}

function indexPath(scopeId: string) {
  return `${scopeRoot(scopeId)}${INDEX_FILENAME}`;
}

function bindingPath(scopeId: string) {
  return `${scopeRoot(scopeId)}${BINDING_FILENAME}`;
}

function progressPath(scopeId: string) {
  return `${scopeRoot(scopeId)}${PROGRESS_FILENAME}`;
}

function learningPath(scopeId: string) {
  return `${scopeRoot(scopeId)}${LEARNING_FILENAME}`;
}

function chapterRoot(scopeId: string, bookId: string, trackId: string) {
  return `${scopeRoot(scopeId)}${digestText(bookId)}/${digestText(trackId)}/`;
}

function absoluteUrl(value: string) {
  if (/^https?:\/\//i.test(value)) return value;
  return `${getApiBaseUrl()}${value.startsWith("/") ? "" : "/"}${value}`;
}

async function ensureScopeRoot(scopeId: string) {
  await makeDirectoryAsync(scopeRoot(scopeId), { intermediates: true });
}

async function atomicJsonWrite(
  path: string,
  value: unknown,
  assertCurrent?: () => void,
) {
  const temporary = `${path}.${Date.now()}.${Math.random().toString(36).slice(2)}.tmp`;
  await writeAsStringAsync(temporary, JSON.stringify(value), {
    encoding: EncodingType.UTF8,
  });
  try {
    assertCurrent?.();
    await moveAsync({ from: temporary, to: path });
  } finally {
    await deleteAsync(temporary, { idempotent: true });
  }
}

async function readBinding(
  scopeId: string,
): Promise<ExplicitDownloadOwnerBinding | null> {
  try {
    const raw = await readAsStringAsync(bindingPath(scopeId), {
      encoding: EncodingType.UTF8,
    });
    const value = JSON.parse(raw) as ExplicitDownloadOwnerBinding;
    return value.schema === AUDIO_DOWNLOAD_SCHEMA_VERSION &&
      value.ownerScope === scopeId
      ? value
      : null;
  } catch {
    return null;
  }
}

async function readIndex(scopeId: string): Promise<AudioDownloadRecord[]> {
  try {
    const raw = await readAsStringAsync(indexPath(scopeId), {
      encoding: EncodingType.UTF8,
    });
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value) ? value.filter(isAudioDownloadRecord) : [];
  } catch {
    return [];
  }
}

async function writeIndex(
  scopeId: string,
  mutate: (records: AudioDownloadRecord[]) => AudioDownloadRecord[],
  assertCurrent?: () => void,
) {
  const previous = indexWrites.get(scopeId) ?? Promise.resolve();
  const operation = previous
    .catch(() => undefined)
    .then(async () => {
      await ensureScopeRoot(scopeId);
      const previousRecords = await readIndex(scopeId);
      const existingBinding = await readBinding(scopeId);
      assertCurrent?.();
      if (assertCurrent && existingBinding?.admissionRevokedAt != null)
        throw downloadCancelled();
      try {
        await atomicJsonWrite(
          indexPath(scopeId),
          mutate(previousRecords),
          assertCurrent,
        );
        assertCurrent?.();
        // Existing bindings are owned by login/logout, not download completion.
        if (!existingBinding)
          await atomicJsonWrite(
            bindingPath(scopeId),
            {
              schema: AUDIO_DOWNLOAD_SCHEMA_VERSION,
              ownerScope: scopeId,
              establishedAt: Date.now(),
              admissionRevokedAt: null,
            } satisfies ExplicitDownloadOwnerBinding,
            assertCurrent,
          );
        assertCurrent?.();
      } catch (error) {
        // A native rename can finish after cancellation. Roll back inside this
        // serialized mutation, before allowing later writes to this index.
        await atomicJsonWrite(indexPath(scopeId), previousRecords);
        throw error;
      }
      emitChanged();
    });
  indexWrites.set(scopeId, operation);
  try {
    await operation;
  } finally {
    if (indexWrites.get(scopeId) === operation) indexWrites.delete(scopeId);
  }
}

async function readProgressIndex(
  scopeId: string,
): Promise<LocalAudiobookProgressRecord[]> {
  try {
    const raw = await readAsStringAsync(progressPath(scopeId), {
      encoding: EncodingType.UTF8,
    });
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value)
      ? value.filter(isLocalAudiobookProgressRecord)
      : [];
  } catch {
    return [];
  }
}

async function updateProgressIndex(
  scopeId: string,
  bookId: string,
  origin: AudiobookProgressOrigin,
  update: (
    current: LocalAudiobookProgressRecord | null,
  ) => LocalAudiobookProgressRecord,
) {
  const previous = progressWrites.get(scopeId) ?? Promise.resolve();
  let result: LocalAudiobookProgressRecord | null = null;
  const operation = previous
    .catch(() => undefined)
    .then(async () => {
      await ensureScopeRoot(scopeId);
      const records = await readProgressIndex(scopeId);
      const current =
        records.find(
          (record) => record.bookId === bookId && record.origin === origin,
        ) ?? null;
      result = update(current);
      await atomicJsonWrite(progressPath(scopeId), [
        ...records.filter(
          (record) => record.bookId !== bookId || record.origin !== origin,
        ),
        result,
      ]);
    });
  progressWrites.set(scopeId, operation);
  try {
    await operation;
  } finally {
    if (progressWrites.get(scopeId) === operation) {
      progressWrites.delete(scopeId);
    }
  }
  if (!result) throw new Error("Audiobook progress could not be stored");
  return result;
}

async function readLearningIndex(
  scopeId: string,
): Promise<LocalAudiobookStudyDocument[]> {
  try {
    const raw = await readAsStringAsync(learningPath(scopeId), {
      encoding: EncodingType.UTF8,
    });
    const value: unknown = JSON.parse(raw);
    return Array.isArray(value)
      ? value.filter(isLocalAudiobookStudyDocument)
      : [];
  } catch {
    return [];
  }
}

async function updateLearningIndex(
  scopeId: string,
  identity: AudiobookStudyIdentity,
  update: (
    current: LocalAudiobookStudyDocument | null,
  ) => LocalAudiobookStudyDocument,
) {
  const scopeKey = buildAudiobookStudyScopeId(identity);
  const previous = learningWrites.get(scopeId) ?? Promise.resolve();
  let result: LocalAudiobookStudyDocument | null = null;
  const operation = previous
    .catch(() => undefined)
    .then(async () => {
      await ensureScopeRoot(scopeId);
      const documents = await readLearningIndex(scopeId);
      const current =
        documents.find((document) => document.scopeId === scopeKey) ?? null;
      result = update(current);
      await atomicJsonWrite(learningPath(scopeId), [
        ...documents.filter((document) => document.scopeId !== scopeKey),
        result,
      ]);
    });
  learningWrites.set(scopeId, operation);
  try {
    await operation;
  } finally {
    if (learningWrites.get(scopeId) === operation) {
      learningWrites.delete(scopeId);
    }
  }
  if (!result) throw new Error("Audiobook learning data could not be stored");
  return result;
}

async function hashFile(
  uri: string,
): Promise<{ digest: string; size: number }> {
  const { File, FileMode } = await import("expo-file-system");
  const file = new File(uri);
  const handle = file.open(FileMode.ReadOnly);
  const hash = sha256.create();
  let size = 0;
  try {
    while (size < handle.size) {
      const bytes = handle.readBytes(
        Math.min(HASH_CHUNK_BYTES, handle.size - size),
      );
      if (bytes.byteLength === 0) break;
      hash.update(bytes);
      size += bytes.byteLength;
      if (size < handle.size) {
        await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
  } finally {
    handle.close();
  }
  return { digest: bytesToHex(hash.digest()), size };
}

async function retainCover(
  scopeId: string,
  book: AudiobookBook,
): Promise<string | null> {
  if (!book.cover_image_url) return null;
  const destination = `${scopeRoot(scopeId)}${digestText(book.id)}.cover`;
  const current = await getInfoAsync(destination);
  if (current.exists && !current.isDirectory) return destination;
  try {
    const token = await authService.getAccessToken();
    const result = await downloadAsync(
      absoluteUrl(book.cover_image_url),
      `${destination}.partial`,
      token ? { headers: { Authorization: `Bearer ${token}` } } : {},
    );
    if (result.status !== 200) {
      await deleteAsync(result.uri, { idempotent: true });
      return null;
    }
    await moveAsync({ from: result.uri, to: destination });
    return destination;
  } catch (error) {
    reportMobileActionFailure(error, {
      operation: "audiobook.download.cover",
      severity: "warning",
    });
    return null;
  }
}

function downloadCancelled() {
  return Object.assign(
    new Error("Download account changed or download cancelled"),
    {
      name: "AbortError",
      code: "account_changed",
    },
  );
}

function activeKey(scopeId: string, bookId: string, trackId: string) {
  return `${scopeId}\u0000${bookId}\u0000${trackId}`;
}

class AudiobookDownloadService {
  async hasOfflineAdmission(bookId?: string | null): Promise<boolean> {
    const scope = await getActiveMobilePersistenceScope();
    const binding = await readBinding(scope.scopeId);
    if (!binding || binding.admissionRevokedAt != null) return false;
    const records = await this.list(scope.scopeId);
    return bookId
      ? records.some((record) => record.parentId === bookId)
      : records.length > 0;
  }

  async restoreOfflineAdmission(): Promise<boolean> {
    const isCurrent = authService.captureRuntimeGuard();
    const scope = await getActiveMobilePersistenceScope();
    const binding = await readBinding(scope.scopeId);
    if (!binding || !isCurrent()) return false;
    await atomicJsonWrite(
      bindingPath(scope.scopeId),
      {
        ...binding,
        admissionRevokedAt: null,
      } satisfies ExplicitDownloadOwnerBinding,
      () => {
        if (!isCurrent()) throw downloadCancelled();
      },
    );
    return isCurrent();
  }

  async revokeOfflineAdmission(): Promise<void> {
    const scope = await getActiveMobilePersistenceScope();
    await this.cancelScope(scope.scopeId);
    const binding = await readBinding(scope.scopeId);
    if (!binding) return;
    await atomicJsonWrite(bindingPath(scope.scopeId), {
      ...binding,
      admissionRevokedAt: Date.now(),
    } satisfies ExplicitDownloadOwnerBinding);
  }

  async list(scopeId?: string): Promise<AudioDownloadRecord[]> {
    const scope = scopeId
      ? { scopeId }
      : await getActiveMobilePersistenceScope();
    const records = await readIndex(scope.scopeId);
    const verified: AudioDownloadRecord[] = [];
    for (const record of records) {
      const info = await getInfoAsync(record.storageRef);
      if (
        info.exists &&
        !info.isDirectory &&
        "size" in info &&
        info.size === record.byteSize
      ) {
        verified.push(record);
      }
    }
    if (verified.length !== records.length) {
      await writeIndex(scope.scopeId, () => verified);
    }
    return verified;
  }

  async get(
    bookId: string,
    trackId: string,
    scopeId?: string,
  ): Promise<AudioDownloadRecord | null> {
    const records = await this.list(scopeId);
    return (
      records.find(
        (record) => record.parentId === bookId && record.resourceId === trackId,
      ) ?? null
    );
  }

  async getProgress(
    bookId: string,
    origin: AudiobookProgressOrigin = "remote",
    scopeId?: string,
  ): Promise<LocalAudiobookProgressRecord | null> {
    const scope = scopeId
      ? { scopeId }
      : await getActiveMobilePersistenceScope();
    return (
      (await readProgressIndex(scope.scopeId)).find(
        (record) => record.bookId === bookId && record.origin === origin,
      ) ?? null
    );
  }

  async stageProgress(input: {
    scopeId: string;
    snapshot: Omit<AudiobookProgressSnapshot, "updatedAt">;
    eventId: string;
    resolveConflict?: "device";
  }): Promise<LocalAudiobookProgressRecord> {
    return updateProgressIndex(
      input.scopeId,
      input.snapshot.bookId,
      input.snapshot.origin,
      (previous) =>
        createLocalAudiobookProgressMutation({
          previous,
          ownerScope: input.scopeId,
          snapshot: input.snapshot,
          eventId: input.eventId,
          resolveConflict: input.resolveConflict,
        }),
    );
  }

  async acknowledgeProgress(input: {
    scopeId: string;
    eventId: string;
    server: AudiobookProgressSnapshot;
  }): Promise<LocalAudiobookProgressRecord> {
    return updateProgressIndex(
      input.scopeId,
      input.server.bookId,
      input.server.origin,
      (current) =>
        current
          ? acknowledgeLocalAudiobookProgress({
              record: current,
              eventId: input.eventId,
              server: input.server,
            })
          : acceptServerAudiobookProgress({
              ownerScope: input.scopeId,
              server: input.server,
            }),
    );
  }

  async recordProgressConflict(input: {
    scopeId: string;
    eventId: string;
    server: AudiobookProgressSnapshot;
  }): Promise<LocalAudiobookProgressRecord> {
    return updateProgressIndex(
      input.scopeId,
      input.server.bookId,
      input.server.origin,
      (current) =>
        current
          ? conflictLocalAudiobookProgress({
              record: current,
              eventId: input.eventId,
              server: input.server,
            })
          : acceptServerAudiobookProgress({
              ownerScope: input.scopeId,
              server: input.server,
            }),
    );
  }

  async storeServerProgress(input: {
    scopeId: string;
    server: AudiobookProgressSnapshot;
    force?: boolean;
  }): Promise<LocalAudiobookProgressRecord> {
    return updateProgressIndex(
      input.scopeId,
      input.server.bookId,
      input.server.origin,
      (current) =>
        !input.force && (current?.pending || current?.conflict)
          ? current
          : acceptServerAudiobookProgress({
              ownerScope: input.scopeId,
              server: input.server,
              previous: current,
            }),
    );
  }

  async getStudyDocument(
    identity: AudiobookStudyIdentity,
    scopeId?: string,
  ): Promise<LocalAudiobookStudyDocument | null> {
    const scope = scopeId
      ? { scopeId }
      : await getActiveMobilePersistenceScope();
    const scopeKey = buildAudiobookStudyScopeId(identity);
    return (
      (await readLearningIndex(scope.scopeId)).find(
        (document) => document.scopeId === scopeKey,
      ) ?? null
    );
  }

  async stageStudyDocument(input: {
    scopeId: string;
    identity: AudiobookStudyIdentity;
    collections: AudiobookStudyCollections;
    mutationId: string;
  }): Promise<LocalAudiobookStudyDocument> {
    return updateLearningIndex(input.scopeId, input.identity, (previous) =>
      stageAudiobookStudyMutation({
        previous,
        ownerScope: input.scopeId,
        identity: input.identity,
        collections: input.collections,
        mutationId: input.mutationId,
      }),
    );
  }

  async acknowledgeStudyDocument(input: {
    scopeId: string;
    identity: AudiobookStudyIdentity;
    mutationId: string;
    server: AudiobookStudyServerSnapshot;
  }): Promise<LocalAudiobookStudyDocument> {
    return updateLearningIndex(input.scopeId, input.identity, (current) =>
      current
        ? acknowledgeAudiobookStudyMutation({
            record: current,
            mutationId: input.mutationId,
            server: input.server,
          })
        : acceptAudiobookStudyServerSnapshot({
            ownerScope: input.scopeId,
            identity: input.identity,
            server: input.server,
          }),
    );
  }

  async storeServerStudyDocument(input: {
    scopeId: string;
    identity: AudiobookStudyIdentity;
    server: AudiobookStudyServerSnapshot;
  }): Promise<LocalAudiobookStudyDocument> {
    return updateLearningIndex(input.scopeId, input.identity, (current) =>
      current?.pending
        ? current
        : acceptAudiobookStudyServerSnapshot({
            ownerScope: input.scopeId,
            identity: input.identity,
            server: input.server,
            previous: current,
          }),
    );
  }

  async downloadChapter({
    book,
    chapter,
    onProgress,
  }: MobileAudiobookDownloadInput): Promise<AudioDownloadRecord> {
    const isCurrentRuntime = authService.captureRuntimeGuard();
    const scope = await getActiveMobilePersistenceScope();
    const scopeId = scope.scopeId;
    const key = activeKey(scopeId, book.id, chapter.track_id);
    if (activeDownloads.has(key)) {
      throw Object.assign(new Error("Chapter download is already active"), {
        code: "download_in_progress",
      });
    }
    const operation: ActiveDownload = {};
    activeDownloads.set(key, operation);
    const assertCurrent = () => {
      if (!isCurrentRuntime() || activeDownloads.get(key) !== operation)
        throw downloadCancelled();
    };
    const taskId = `download:${book.id}:${chapter.track_id}`;
    let lastTaskPublishedAt = 0;
    const publishTask = (
      stage: "preparing" | "downloading" | "saving",
      progress?: number,
      force = false,
    ) => {
      if (!isCurrentRuntime() || activeDownloads.get(key) !== operation) return;
      const now = Date.now();
      if (!force && now - lastTaskPublishedAt < 500) return;
      lastTaskPublishedAt = now;
      upsertAudiobookBackgroundTask({
        id: taskId,
        ownerScope: scopeId,
        kind: "download",
        platform: "mobile",
        sourceId: "mobile:audiobook-download",
        resource: {
          type: "audiobook_chapter",
          id: chapter.track_id,
          title: chapter.title,
          sourceId: book.id,
          sourceTitle: book.title,
        },
        stage,
        progress,
      });
    };
    publishTask("preparing", 0, true);
    onProgress?.({
      resourceId: chapter.track_id,
      status: "preparing",
      receivedBytes: 0,
      totalBytes: chapter.file_size_bytes,
    });
    try {
      assertCurrent();
      await this.restoreOfflineAdmission();
      const existing = await this.get(book.id, chapter.track_id, scopeId);
      assertCurrent();
      if (
        existing &&
        (!chapter.media_revision ||
          existing.sourceRevision === chapter.media_revision)
      )
        return existing;
      const access = await audiobookApi.prepareTrackDownload(
        book.id,
        chapter.track_id,
      );
      const currentScope = await getActiveMobilePersistenceScope();
      assertCurrent();
      if (currentScope.scopeId !== scopeId) {
        throw Object.assign(new Error("Download account changed"), {
          name: "AbortError",
          code: "account_changed",
        });
      }
      if (
        access.content_length === null ||
        access.content_length <= 0 ||
        access.content_length > MAX_AUDIO_BYTES
      ) {
        throw Object.assign(
          new Error("Chapter cannot be verified for download"),
          {
            code:
              access.content_length !== null &&
              access.content_length > MAX_AUDIO_BYTES
                ? "download_too_large"
                : "download_verification_failed",
          },
        );
      }
      const expectedLength = access.content_length;
      const freeBytes = await getFreeDiskStorageAsync();
      const requiredBytes = expectedLength;
      if (freeBytes < requiredBytes) {
        throw Object.assign(new Error("Insufficient device storage"), {
          code: "insufficient_storage",
        });
      }

      const directory = chapterRoot(scopeId, book.id, chapter.track_id);
      await makeDirectoryAsync(directory, { intermediates: true });
      const suffix = access.content_type?.includes("mp4") ? ".m4a" : ".mp3";
      const transferId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const partial = `${directory}.${transferId}.partial`;
      const destination = `${directory}${access.media_revision}-${transferId}${suffix}`;
      await deleteAsync(partial, { idempotent: true });
      const progress = (event: DownloadProgressData) => {
        if (!isCurrentRuntime() || activeDownloads.get(key) !== operation)
          return;
        onProgress?.({
          resourceId: chapter.track_id,
          status: "downloading",
          receivedBytes: event.totalBytesWritten,
          totalBytes:
            event.totalBytesExpectedToWrite > 0
              ? event.totalBytesExpectedToWrite
              : expectedLength,
        });
        publishTask(
          "downloading",
          event.totalBytesExpectedToWrite > 0
            ? event.totalBytesWritten / event.totalBytesExpectedToWrite
            : event.totalBytesWritten / expectedLength,
        );
      };
      const resumable = createDownloadResumable(
        absoluteUrl(access.download_url),
        partial,
        {},
        progress,
      );
      assertCurrent();
      operation.resumable = resumable;
      try {
        const result = await resumable.downloadAsync();
        if (!result || result.status !== 200) {
          if (result) await deleteAsync(result.uri, { idempotent: true });
          throw Object.assign(new Error("Chapter download failed"), {
            code: "download_transport_failed",
          });
        }
        const observed = await hashFile(result.uri);
        if (
          observed.digest !== access.media_revision ||
          observed.size !== expectedLength
        ) {
          await deleteAsync(result.uri, { idempotent: true });
          throw Object.assign(new Error("Chapter verification failed"), {
            code: "download_verification_failed",
          });
        }
        const latestScope = await getActiveMobilePersistenceScope();
        assertCurrent();
        if (latestScope.scopeId !== scopeId) {
          await deleteAsync(result.uri, { idempotent: true });
          throw Object.assign(new Error("Download account changed"), {
            name: "AbortError",
            code: "account_changed",
          });
        }
        await deleteAsync(destination, { idempotent: true });
        await moveAsync({ from: result.uri, to: destination });

        let transcript: AudioDownloadRecord["transcript"] = null;
        let transcriptRevision: string | null = null;
        try {
          const publication = await audiobookApi.getTrackTranscript(
            book.id,
            chapter.track_id,
          );
          if (
            publication.status === "ready" &&
            publication.media_revision === access.media_revision
          ) {
            transcriptRevision = publication.transcript_revision;
            transcript = publication.segments.map((segment) => ({
              startTime: segment.start_time,
              endTime: segment.end_time,
              text: segment.text,
            }));
          }
        } catch {
          // Audio completion remains valid without an optional transcript snapshot.
        }
        assertCurrent();
        publishTask("saving", 1, true);
        const artworkStorageRef = await retainCover(scopeId, book);
        const record: AudioDownloadRecord = {
          schema: AUDIO_DOWNLOAD_SCHEMA_VERSION,
          ownerScope: scopeId,
          sourceType: "audiobook",
          resourceId: chapter.track_id,
          parentId: book.id,
          title: chapter.title,
          parentTitle: book.title,
          creator: book.author,
          language: book.language,
          artworkStorageRef,
          storageRef: destination,
          mediaRevision: access.media_revision,
          sourceRevision: chapter.media_revision,
          byteSize: observed.size,
          contentType: access.content_type || "audio/mpeg",
          chapterIndex: chapter.track_index,
          chapterCount: book.chapters.length,
          ...audiobookDownloadChapterMetadata(book.chapters, chapter),
          transcriptRevision,
          transcript,
          subscribed: book.subscribed,
          completedAt: Date.now(),
        };
        try {
          await writeIndex(
            scopeId,
            (records) => [
              ...records.filter(
                (item) =>
                  item.parentId !== book.id ||
                  item.resourceId !== chapter.track_id,
              ),
              record,
            ],
            assertCurrent,
          );
        } catch (error) {
          await deleteAsync(destination, { idempotent: true });
          throw error;
        }
        if (existing?.storageRef && existing.storageRef !== destination) {
          await deleteAsync(existing.storageRef, { idempotent: true });
        }
        return record;
      } catch (error) {
        await deleteAsync(destination, { idempotent: true });
        throw error;
      } finally {
        await deleteAsync(partial, { idempotent: true });
      }
    } finally {
      if (activeDownloads.get(key) === operation) activeDownloads.delete(key);
      removeAudiobookBackgroundTask(scopeId, taskId);
    }
  }

  async cancelScope(scopeId: string): Promise<void> {
    const prefix = `${scopeId}\u0000`;
    const cancellations: Promise<unknown>[] = [];
    for (const [key, download] of activeDownloads) {
      if (!key.startsWith(prefix)) continue;
      activeDownloads.delete(key);
      if (download.resumable)
        cancellations.push(
          download.resumable.cancelAsync().catch(() => undefined),
        );
    }
    await Promise.all([
      ...cancellations,
      indexWrites.get(scopeId)?.catch(() => undefined),
    ]);
  }

  async cancel(bookId: string, trackId: string): Promise<void> {
    const scope = await getActiveMobilePersistenceScope();
    const key = activeKey(scope.scopeId, bookId, trackId);
    const active = activeDownloads.get(key);
    if (!active) return;
    activeDownloads.delete(key);
    await active.resumable?.cancelAsync().catch(() => undefined);
  }

  async remove(bookId: string, trackId: string): Promise<boolean> {
    const scope = await getActiveMobilePersistenceScope();
    const record = await this.get(bookId, trackId, scope.scopeId);
    if (!record) return false;
    await this.cancel(bookId, trackId);
    await deleteAsync(record.storageRef, { idempotent: true });
    await writeIndex(scope.scopeId, (records) =>
      records.filter(
        (item) => item.parentId !== bookId || item.resourceId !== trackId,
      ),
    );
    return true;
  }

  async removeBook(bookId: string): Promise<number> {
    const scope = await getActiveMobilePersistenceScope();
    const records = (await this.list(scope.scopeId)).filter(
      (record) => record.parentId === bookId,
    );
    for (const record of records) {
      await this.cancel(bookId, record.resourceId);
      await deleteAsync(record.storageRef, { idempotent: true });
    }
    await writeIndex(scope.scopeId, (items) =>
      items.filter((item) => item.parentId !== bookId),
    );
    return records.length;
  }
}

export const audiobookDownloadService = new AudiobookDownloadService();
