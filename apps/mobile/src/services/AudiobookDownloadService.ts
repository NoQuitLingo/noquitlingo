import { bytesToHex } from "@noble/hashes/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import {
  deleteAsync,
  documentDirectory,
  EncodingType,
  getFreeDiskStorageAsync,
  getInfoAsync,
  makeDirectoryAsync,
  moveAsync,
  readAsStringAsync,
  writeAsStringAsync,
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
  restoreAudiobookStudyDocument,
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
import { transferAudiobookFile } from "./audiobookFileTransfer";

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
  controller: AbortController;
  taskId: string;
}
const activeDownloads = new Map<string, ActiveDownload>();
// Cancellation fences the identity immediately but holds admission until cleanup.
const inFlightDownloads = new Set<ActiveDownload>();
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

function transferHttpStatus(error: unknown): number | null {
  if (!error || typeof error !== "object" || !("status" in error)) return null;
  return typeof error.status === "number" ? error.status : null;
}

function canRelayTransferFailure(error: unknown): boolean {
  const status = transferHttpStatus(error);
  if (status !== null)
    return (
      [401, 403, 408, 429].includes(status) || (status >= 500 && status <= 599)
    );
  // Native file APIs also reject for storage/permission errors. Unknown failures
  // are not enough to authorize another transfer; recognize network causes only.
  const code =
    error && typeof error === "object" && "code" in error
      ? String(error.code)
      : "";
  if (
    [
      "ENOTFOUND",
      "EAI_AGAIN",
      "ECONNRESET",
      "ECONNREFUSED",
      "ETIMEDOUT",
      "ENETUNREACH",
      "EHOSTUNREACH",
      // iOS ATS rejects an HTTP publisher before any bytes are transferred.
      // An explicitly enabled same-backend relay may still serve it over the
      // admitted connection; never weaken ATS or retry storage/file failures.
      "-1022",
    ].includes(code)
  )
    return true;
  const message = error instanceof Error ? error.message.slice(0, 2048) : "";
  return /\b(UnknownHostException|SocketTimeoutException|SocketException|ECONNRESET|ENOTFOUND|ETIMEDOUT)\b|Unable to resolve host|Network request failed|network connection was lost|Internet connection appears to be offline|Connection (reset|refused)|Network is unreachable|App Transport Security policy requires the use of a secure connection/i.test(
    message,
  );
}

function responseHeader(
  headers: Record<string, string> | undefined,
  name: string,
): string | undefined {
  return Object.entries(headers ?? {}).find(
    ([key]) => key.toLowerCase() === name,
  )?.[1];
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
  const path = learningPath(scopeId);
  if (!(await getInfoAsync(path)).exists) return [];
  const raw = await readAsStringAsync(path, { encoding: EncodingType.UTF8 });
  const value: unknown = JSON.parse(raw);
  if (!Array.isArray(value)) throw new Error("Invalid Study Basket storage");
  return value.map((document) =>
    restoreAudiobookStudyDocument(document, scopeId),
  );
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
  assertCurrent: () => void,
): Promise<{ digest: string; size: number }> {
  const { File, FileMode } = await import("expo-file-system");
  assertCurrent();
  const file = new File(uri);
  const handle = file.open(FileMode.ReadOnly);
  const hash = sha256.create();
  let size = 0;
  try {
    if (handle.size <= 0 || handle.size > MAX_AUDIO_BYTES)
      throw Object.assign(new Error("Invalid completed audio size"), {
        code: "download_verification_failed",
      });
    const expectedSize = handle.size;
    while (size < handle.size) {
      assertCurrent();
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
    assertCurrent();
    if (size !== expectedSize || handle.size !== expectedSize)
      throw Object.assign(new Error("Incomplete audio file"), {
        code: "download_verification_failed",
      });
  } finally {
    handle.close();
  }
  return { digest: bytesToHex(hash.digest()), size };
}

async function retainCover(
  scopeId: string,
  book: AudiobookBook,
  signal: AbortSignal,
  assertCurrent: () => void,
): Promise<string | null> {
  if (!book.cover_image_url) return null;
  const destination = `${scopeRoot(scopeId)}${digestText(book.id)}.cover`;
  const temporary = `${destination}.${Date.now()}-${Math.random().toString(36).slice(2)}.partial`;
  try {
    const coverUrl = new URL(absoluteUrl(book.cover_image_url));
    // Cover credentials must never follow a redirect to a publisher.
    if (
      coverUrl.origin !== new URL(getApiBaseUrl()).origin ||
      coverUrl.username ||
      coverUrl.password
    )
      return null;
    const current = await getInfoAsync(destination);
    assertCurrent();
    if (
      current.exists &&
      !current.isDirectory &&
      current.size > 0 &&
      current.size <= 5 * 1024 * 1024
    )
      return destination;
    const token = await authService.getAccessToken();
    assertCurrent();
    const freeBytes = await getFreeDiskStorageAsync();
    const result = await transferAudiobookFile({
      url: coverUrl.href,
      destination: temporary,
      signal,
      assertCurrent,
      maxBytes: 5 * 1024 * 1024,
      freeBytes,
      kind: "cover",
      publisher: false,
      backendToken: token,
    });
    assertCurrent();
    await moveAsync({ from: result.uri, to: destination });
    assertCurrent();
    return destination;
  } catch (error) {
    assertCurrent();
    reportMobileActionFailure(error, {
      operation: "audiobook.download.cover",
      severity: "warning",
    });
    return null;
  } finally {
    await deleteAsync(temporary, { idempotent: true });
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
              // An HTTP receipt is not a newer playback observation than a
              // native pause or rewind recorded while the request was in flight.
              now: current.localUpdatedAt,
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
    if (inFlightDownloads.size >= 2) {
      throw Object.assign(new Error("Audiobook download slots are occupied"), {
        code: "download_busy",
      });
    }
    const taskId = `download:${book.id}:${chapter.track_id}`;
    const operation: ActiveDownload = {
      controller: new AbortController(),
      taskId,
    };
    activeDownloads.set(key, operation);
    inFlightDownloads.add(operation);
    const assertCurrent = () => {
      if (!isCurrentRuntime() || activeDownloads.get(key) !== operation)
        throw downloadCancelled();
    };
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
      let access = await audiobookApi.getTrackMediaAccess(
        book.id,
        chapter.track_id,
        { signal: operation.controller.signal },
      );
      const currentScope = await getActiveMobilePersistenceScope();
      assertCurrent();
      if (currentScope.scopeId !== scopeId) {
        throw Object.assign(new Error("Download account changed"), {
          name: "AbortError",
          code: "account_changed",
        });
      }
      // Feed-declared size is a hint. Admission and completion limits apply to
      // HTTP response length and bytes actually transferred, not that estimate.
      const freeBytes = await getFreeDiskStorageAsync();
      if (!Number.isFinite(freeBytes) || freeBytes <= 0) {
        throw Object.assign(new Error("Insufficient device storage"), {
          code: "insufficient_storage",
        });
      }

      const directory = chapterRoot(scopeId, book.id, chapter.track_id);
      await makeDirectoryAsync(directory, { intermediates: true });
      const suffix = access.content_type?.includes("mp4") ? ".m4a" : ".mp3";
      const transferId = `${Date.now()}-${Math.random().toString(36).slice(2)}`;
      const partial = `${directory}.${transferId}.partial`;
      const destination = `${directory}${transferId}${suffix}`;
      await deleteAsync(partial, { idempotent: true });
      const progress = (receivedBytes: number, totalBytes: number | null) => {
        assertCurrent();
        onProgress?.({
          resourceId: chapter.track_id,
          status: "downloading",
          receivedBytes,
          totalBytes,
        });
        publishTask(
          "downloading",
          totalBytes ? receivedBytes / totalBytes : undefined,
        );
      };
      const transfer = async (url: string, publisher = true) => {
        assertCurrent();
        if (
          access.book_id !== book.id ||
          access.track_id !== chapter.track_id ||
          !/^[a-f\d]{64}$/i.test(access.source_revision)
        )
          throw Object.assign(new Error("Invalid audiobook source identity"), {
            code: "download_source_invalid",
          });
        try {
          const result = await transferAudiobookFile({
            url,
            destination: partial,
            signal: operation.controller.signal,
            assertCurrent,
            maxBytes: MAX_AUDIO_BYTES,
            freeBytes,
            kind: "audio",
            publisher,
            onProgress: progress,
          });
          assertCurrent();
          return result;
        } catch (error) {
          await deleteAsync(partial, { idempotent: true });
          assertCurrent();
          throw error;
        }
      };
      try {
        let result: Awaited<ReturnType<typeof transfer>> | undefined;
        try {
          result = await transfer(access.audio_url);
        } catch (error) {
          assertCurrent();
          let directError = error;
          const status = transferHttpStatus(error);
          if (status !== null && [401, 403, 404, 410].includes(status)) {
            const previous = access;
            access = await audiobookApi.refreshTrackMedia(
              book.id,
              chapter.track_id,
              { signal: operation.controller.signal },
            );
            assertCurrent();
            if (
              access.audio_url !== previous.audio_url ||
              access.source_revision !== previous.source_revision
            ) {
              try {
                result = await transfer(access.audio_url);
              } catch (retryError) {
                directError = retryError;
              }
            }
          }
          assertCurrent();
          if (!result) {
            if (!access.relay_url || !canRelayTransferFailure(directError))
              throw directError;
            const relay = new URL(absoluteUrl(access.relay_url));
            const approved = new URL(absoluteUrl(access.download_source_url));
            const backend = new URL(getApiBaseUrl());
            const chapterPath = `${backend.pathname.replace(/\/$/, "")}/api/content/audiobook/books/${encodeURIComponent(book.id)}/chapters/${encodeURIComponent(chapter.track_id)}`;
            if (
              approved.origin !== backend.origin ||
              approved.username ||
              approved.password ||
              approved.hash ||
              approved.pathname !== `${chapterPath}/download-source` ||
              [...approved.searchParams.keys()].some(
                (key) => key !== "media_token",
              ) ||
              approved.searchParams.getAll("media_token").length !== 1 ||
              relay.origin !== approved.origin ||
              relay.username ||
              relay.password ||
              relay.hash ||
              relay.pathname !== `${chapterPath}/audio` ||
              [...relay.searchParams.keys()].some(
                (key) => !["media_token", "download"].includes(key),
              ) ||
              relay.searchParams.getAll("media_token").length !== 1 ||
              !relay.searchParams.get("media_token") ||
              relay.searchParams.get("media_token") !==
                approved.searchParams.get("media_token")
            )
              throw Object.assign(new Error("Invalid audiobook relay URL"), {
                code: "download_source_invalid",
              });
            result = await transfer(relay.href, false);
          }
        }
        assertCurrent();
        if (!result) throw downloadCancelled();
        const declared = responseHeader(result.headers, "content-length");
        const encoding = responseHeader(result.headers, "content-encoding");
        const contentType =
          responseHeader(result.headers, "content-type") ||
          access.content_type ||
          "audio/mpeg";
        const observed = await hashFile(result.uri, assertCurrent);
        if (
          observed.size !== result.byteSize ||
          (declared !== undefined &&
            (!/^\d+$/.test(declared) || Number(declared) !== observed.size)) ||
          (encoding && encoding.toLowerCase() !== "identity") ||
          !/^(audio\/|application\/(octet-stream|ogg)\b)/i.test(contentType)
        ) {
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
        let transcriptLanguage: string | null = null;
        try {
          const publication = await audiobookApi.getTrackTranscript(
            book.id,
            chapter.track_id,
            { signal: operation.controller.signal },
          );
          if (
            publication.status === "ready" &&
            publication.source_revision === access.source_revision
          ) {
            transcriptRevision = publication.transcript_revision;
            transcriptLanguage = publication.content_language ?? null;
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
        const artworkStorageRef = await retainCover(
          scopeId,
          book,
          operation.controller.signal,
          assertCurrent,
        );
        assertCurrent();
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
          mediaRevision: observed.digest,
          sourceRevision: access.source_revision,
          byteSize: observed.size,
          contentType,
          chapterIndex: chapter.track_index,
          chapterCount: book.chapters.length,
          ...audiobookDownloadChapterMetadata(book.chapters, chapter),
          transcriptRevision,
          transcriptLanguage,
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
      inFlightDownloads.delete(operation);
      if (activeDownloads.get(key) === operation) {
        activeDownloads.delete(key);
        removeAudiobookBackgroundTask(scopeId, taskId);
      }
    }
  }

  async purgeScope(scopeId: string): Promise<void> {
    await this.cancelScope(scopeId);
    await Promise.all([
      indexWrites.get(scopeId),
      progressWrites.get(scopeId),
      learningWrites.get(scopeId),
    ]);
    await deleteAsync(scopeRoot(scopeId), { idempotent: true });
    emitChanged();
  }

  async cancelScope(scopeId: string): Promise<void> {
    const prefix = `${scopeId}\u0000`;
    for (const [key, download] of activeDownloads) {
      if (!key.startsWith(prefix)) continue;
      activeDownloads.delete(key);
      download.controller.abort();
      removeAudiobookBackgroundTask(scopeId, download.taskId);
    }
    await indexWrites.get(scopeId)?.catch(() => undefined);
  }

  async cancel(bookId: string, trackId: string): Promise<void> {
    const scope = await getActiveMobilePersistenceScope();
    const key = activeKey(scope.scopeId, bookId, trackId);
    const active = activeDownloads.get(key);
    if (!active) return;
    activeDownloads.delete(key);
    active.controller.abort();
    removeAudiobookBackgroundTask(scope.scopeId, active.taskId);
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
