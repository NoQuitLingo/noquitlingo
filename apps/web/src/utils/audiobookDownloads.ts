import { bytesToHex } from "@noble/hashes/utils.js";
import { sha256 } from "@noble/hashes/sha2.js";
import { authService } from "@lumoralingo/api";
import type {
  AudioDownloadRecord,
  DownloadableAudiobookChapter,
  AudioDownloadTaskState,
  AudiobookProgressOrigin,
  AudiobookProgressSnapshot,
  AudiobookStudyCollections,
  AudiobookStudyIdentity,
  AudiobookStudyServerSnapshot,
  ExplicitDownloadOwnerBinding,
  LocalAudiobookProgressRecord,
  LocalAudiobookStudyDocument,
  OfflineTranscriptSegment,
} from "@lumoralingo/shared";
import {
  AUDIO_DOWNLOAD_SCHEMA_VERSION,
  audiobookDownloadChapterMetadata,
  acceptServerAudiobookProgress,
  acknowledgeLocalAudiobookProgress,
  acknowledgeAudiobookStudyMutation,
  acceptAudiobookStudyServerSnapshot,
  buildAudiobookStudyScopeId,
  conflictLocalAudiobookProgress,
  createLocalAudiobookProgressMutation,
  isLocalAudiobookProgressRecord,
  isLocalAudiobookStudyDocument,
  stageAudiobookStudyMutation,
} from "@lumoralingo/shared";
import {
  removeAudiobookBackgroundTask,
  upsertAudiobookBackgroundTask,
} from "@lumoralingo/shared/current-activity";

import {
  getRssAudiobookTranscript,
  prepareRssAudiobookDownload,
} from "../api/audiobook";
import { resolveBackendResourceUrl } from "./mediaUrl";
import { audiobookOwnerScopeHash } from "../services/audiobookOwnerFence";

const DATABASE_NAME = "lumoralingo-audio-downloads-v1";
const DATABASE_VERSION = 3;
const RECORDS_STORE = "records";
const BINDINGS_STORE = "bindings";
const LEASES_STORE = "leases";
const PROGRESS_STORE = "progress";
const STUDY_STORE = "study";
const AUDIO_CACHE_PREFIX = "audiobook-audio-v1";
const OFFLINE_AUDIO_PATH = "/__lumora_offline_audio/";
const LEASE_DURATION_MS = 30 * 60 * 1000;
const MAX_CLIENT_AUDIO_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_CLIENT_COVER_BYTES = 10 * 1024 * 1024;

interface DownloadLease {
  key: string;
  token: string;
  ownerScope: string;
  expiresAt: number;
}

interface DownloadChapterOptions {
  book: {
    id: string;
    title: string;
    author?: string | null;
    language?: string | null;
    subscribed?: boolean;
    cover_image_url?: string | null;
    chapters: readonly DownloadableAudiobookChapter[];
  };
  chapter: DownloadableAudiobookChapter & {
    track_id: string;
    track_index: number;
    title: string;
    file_size_bytes: number | null;
    media_revision: string | null;
    availability: "available" | "removed";
  };
  signal?: AbortSignal;
  onProgress?: (task: AudioDownloadTaskState) => void;
}

const listeners = new Set<() => void>();
let databasePromise: Promise<IDBDatabase> | null = null;
const channel =
  typeof BroadcastChannel === "function"
    ? new BroadcastChannel("lumora-audio-downloads-v1")
    : null;
channel?.addEventListener("message", () => listeners.forEach((emit) => emit()));

function emitChanged() {
  listeners.forEach((emit) => emit());
  channel?.postMessage("changed");
}

export function subscribeAudiobookDownloads(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function openDatabase(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise;
  if (typeof indexedDB === "undefined") {
    return Promise.reject(
      new Error("Audiobook download storage is unavailable"),
    );
  }
  databasePromise = new Promise((resolve, reject) => {
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION);
    request.onupgradeneeded = () => {
      const database = request.result;
      if (!database.objectStoreNames.contains(RECORDS_STORE)) {
        const records = database.createObjectStore(RECORDS_STORE, {
          keyPath: "key",
        });
        records.createIndex("ownerScope", "ownerScope", { unique: false });
        records.createIndex("ownerParent", ["ownerScope", "parentId"], {
          unique: false,
        });
      }
      if (!database.objectStoreNames.contains(BINDINGS_STORE)) {
        database.createObjectStore(BINDINGS_STORE, { keyPath: "ownerScope" });
      }
      if (!database.objectStoreNames.contains(LEASES_STORE)) {
        database.createObjectStore(LEASES_STORE, { keyPath: "key" });
      }
      if (!database.objectStoreNames.contains(PROGRESS_STORE)) {
        const progress = database.createObjectStore(PROGRESS_STORE, {
          keyPath: "key",
        });
        progress.createIndex("ownerScope", "ownerScope", { unique: false });
      }
      if (!database.objectStoreNames.contains(STUDY_STORE)) {
        const study = database.createObjectStore(STUDY_STORE, {
          keyPath: "key",
        });
        study.createIndex("ownerScope", "ownerScope", { unique: false });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () =>
      reject(new Error("Audiobook download storage is busy"));
  });
  return databasePromise;
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error);
    transaction.onabort = () =>
      reject(
        transaction.error ?? new Error("Download storage transaction aborted"),
      );
  });
}

async function postOwnerAdmissionMessage(
  type: "LUMORA_AUDIOBOOK_OWNER" | "LUMORA_AUDIOBOOK_OWNER_REVOKE",
  ownerScope: string,
): Promise<void> {
  if (typeof navigator === "undefined" || !("serviceWorker" in navigator)) {
    return;
  }
  try {
    const registration = await navigator.serviceWorker.ready;
    const worker =
      navigator.serviceWorker.controller ??
      registration.active ??
      registration.waiting;
    if (!worker) return;
    await new Promise<void>((resolve) => {
      const channel = new MessageChannel();
      const timeout = window.setTimeout(resolve, 1000);
      channel.port1.onmessage = () => {
        window.clearTimeout(timeout);
        resolve();
      };
      worker.postMessage(
        { type, scopeHash: audiobookOwnerScopeHash(ownerScope) },
        [channel.port2],
      );
    });
  } catch {
    // Blob URL fallback remains available when the worker cannot be reached.
  }
}

export async function admitAudiobookDownloadOwner(
  ownerScope: string | null,
): Promise<void> {
  if (!ownerScope) return;
  const desktop =
    typeof window === "undefined" ? undefined : window.lumoraDesktop;
  await Promise.all([
    postOwnerAdmissionMessage("LUMORA_AUDIOBOOK_OWNER", ownerScope),
    desktop?.admitAudiobookDownloadOwner?.({ ownerScope }),
  ]);
}

async function setOwnerAdmission(
  ownerScope: string,
  admitted: boolean,
): Promise<boolean> {
  const database = await openDatabase();
  const transaction = database.transaction(BINDINGS_STORE, "readwrite");
  const store = transaction.objectStore(BINDINGS_STORE);
  const binding = (await requestResult(store.get(ownerScope))) as
    ExplicitDownloadOwnerBinding | undefined;
  if (!binding && admitted) {
    await transactionDone(transaction);
    return false;
  }
  store.put({
    schema: AUDIO_DOWNLOAD_SCHEMA_VERSION,
    ownerScope,
    establishedAt: binding?.establishedAt ?? Date.now(),
    ...binding,
    admissionRevokedAt: admitted ? null : Date.now(),
  } satisfies ExplicitDownloadOwnerBinding);
  await transactionDone(transaction);
  return true;
}

export async function restoreAudiobookDownloadOwnerAdmission(
  ownerScope: string | null,
): Promise<boolean> {
  if (!ownerScope) return false;
  const restored = await setOwnerAdmission(ownerScope, true).catch(() => false);
  if (restored) await admitAudiobookDownloadOwner(ownerScope);
  return restored;
}

export async function revokeAudiobookDownloadOwnerAdmission(
  ownerScope: string | null,
): Promise<void> {
  if (!ownerScope) return;
  await setOwnerAdmission(ownerScope, false).catch(() => false);
  const desktop =
    typeof window === "undefined" ? undefined : window.lumoraDesktop;
  await Promise.all([
    postOwnerAdmissionMessage("LUMORA_AUDIOBOOK_OWNER_REVOKE", ownerScope),
    desktop?.revokeAudiobookDownloadOwner?.({ ownerScope }),
  ]);
}

function recordKey(
  ownerScope: string,
  parentId: string,
  resourceId: string,
): string {
  return `${ownerScope}\u0000audiobook\u0000${parentId}\u0000${resourceId}`;
}

interface StoredAudiobookProgressRecord extends LocalAudiobookProgressRecord {
  key: string;
}

function progressKey(
  ownerScope: string,
  bookId: string,
  origin: AudiobookProgressOrigin,
): string {
  return `${ownerScope}\u0000audiobook-progress\u0000${origin}\u0000${bookId}`;
}

function progressWithoutKey(
  value: StoredAudiobookProgressRecord | LocalAudiobookProgressRecord,
): LocalAudiobookProgressRecord {
  const { key: _key, ...record } = value as StoredAudiobookProgressRecord;
  return record;
}

async function updateStoredAudiobookProgress(
  ownerScope: string,
  bookId: string,
  origin: AudiobookProgressOrigin,
  update: (
    current: LocalAudiobookProgressRecord | null,
  ) => LocalAudiobookProgressRecord,
): Promise<LocalAudiobookProgressRecord> {
  const database = await openDatabase();
  const transaction = database.transaction(PROGRESS_STORE, "readwrite");
  const store = transaction.objectStore(PROGRESS_STORE);
  const key = progressKey(ownerScope, bookId, origin);
  const stored = (await requestResult(store.get(key))) as unknown;
  const current = isLocalAudiobookProgressRecord(stored)
    ? progressWithoutKey(stored as StoredAudiobookProgressRecord)
    : null;
  const next = update(current);
  store.put({ ...next, key } satisfies StoredAudiobookProgressRecord);
  await transactionDone(transaction);
  emitChanged();
  return next;
}

export async function getLocalAudiobookProgress(
  bookId: string,
  origin: AudiobookProgressOrigin,
  ownerScope = authService.getSessionScope(),
): Promise<LocalAudiobookProgressRecord | null> {
  if (!ownerScope) return null;
  const database = await openDatabase();
  const transaction = database.transaction(PROGRESS_STORE, "readonly");
  const stored = (await requestResult(
    transaction
      .objectStore(PROGRESS_STORE)
      .get(progressKey(ownerScope, bookId, origin)),
  )) as unknown;
  await transactionDone(transaction);
  return isLocalAudiobookProgressRecord(stored)
    ? progressWithoutKey(stored as StoredAudiobookProgressRecord)
    : null;
}

export async function saveLocalAudiobookProgress(input: {
  ownerScope: string;
  snapshot: Omit<AudiobookProgressSnapshot, "updatedAt">;
  eventId: string;
  resolveConflict?: "device";
}): Promise<LocalAudiobookProgressRecord> {
  return updateStoredAudiobookProgress(
    input.ownerScope,
    input.snapshot.bookId,
    input.snapshot.origin,
    (previous) =>
      createLocalAudiobookProgressMutation({
        previous,
        ownerScope: input.ownerScope,
        snapshot: input.snapshot,
        eventId: input.eventId,
        resolveConflict: input.resolveConflict,
      }),
  );
}

export async function acknowledgeAudiobookProgress(input: {
  ownerScope: string;
  eventId: string;
  server: AudiobookProgressSnapshot;
}): Promise<LocalAudiobookProgressRecord> {
  return updateStoredAudiobookProgress(
    input.ownerScope,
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
            ownerScope: input.ownerScope,
            server: input.server,
          }),
  );
}

export async function recordAudiobookProgressConflict(input: {
  ownerScope: string;
  eventId: string;
  server: AudiobookProgressSnapshot;
}): Promise<LocalAudiobookProgressRecord> {
  return updateStoredAudiobookProgress(
    input.ownerScope,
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
            ownerScope: input.ownerScope,
            server: input.server,
          }),
  );
}

export async function storeServerAudiobookProgress(input: {
  ownerScope: string;
  server: AudiobookProgressSnapshot;
  force?: boolean;
}): Promise<LocalAudiobookProgressRecord> {
  return updateStoredAudiobookProgress(
    input.ownerScope,
    input.server.bookId,
    input.server.origin,
    (current) =>
      !input.force && (current?.pending || current?.conflict)
        ? current
        : acceptServerAudiobookProgress({
            ownerScope: input.ownerScope,
            server: input.server,
            previous: current,
          }),
  );
}

interface StoredAudiobookStudyDocument extends LocalAudiobookStudyDocument {
  key: string;
}

function studyKey(ownerScope: string, scopeId: string): string {
  return `${ownerScope}\u0000audiobook-study\u0000${scopeId}`;
}

function studyWithoutKey(
  value: StoredAudiobookStudyDocument | LocalAudiobookStudyDocument,
): LocalAudiobookStudyDocument {
  const { key: _key, ...document } = value as StoredAudiobookStudyDocument;
  return document;
}

async function updateStoredAudiobookStudyDocument(
  ownerScope: string,
  scopeId: string,
  update: (
    current: LocalAudiobookStudyDocument | null,
  ) => LocalAudiobookStudyDocument,
): Promise<LocalAudiobookStudyDocument> {
  const database = await openDatabase();
  const transaction = database.transaction(STUDY_STORE, "readwrite");
  const store = transaction.objectStore(STUDY_STORE);
  const key = studyKey(ownerScope, scopeId);
  const stored = (await requestResult(store.get(key))) as unknown;
  const current = isLocalAudiobookStudyDocument(stored)
    ? studyWithoutKey(stored as StoredAudiobookStudyDocument)
    : null;
  const next = update(current);
  store.put({ ...next, key } satisfies StoredAudiobookStudyDocument);
  await transactionDone(transaction);
  emitChanged();
  return next;
}

export async function getLocalAudiobookStudyDocument(
  ownerScope: string,
  identity: AudiobookStudyIdentity,
): Promise<LocalAudiobookStudyDocument | null> {
  const scopeId = buildAudiobookStudyScopeId(identity);
  const database = await openDatabase();
  const transaction = database.transaction(STUDY_STORE, "readonly");
  const stored = (await requestResult(
    transaction.objectStore(STUDY_STORE).get(studyKey(ownerScope, scopeId)),
  )) as unknown;
  await transactionDone(transaction);
  return isLocalAudiobookStudyDocument(stored)
    ? studyWithoutKey(stored as StoredAudiobookStudyDocument)
    : null;
}

export async function stageLocalAudiobookStudyDocument(input: {
  ownerScope: string;
  identity: AudiobookStudyIdentity;
  collections: AudiobookStudyCollections;
  mutationId: string;
}): Promise<LocalAudiobookStudyDocument> {
  const scopeId = buildAudiobookStudyScopeId(input.identity);
  return updateStoredAudiobookStudyDocument(
    input.ownerScope,
    scopeId,
    (previous) =>
      stageAudiobookStudyMutation({
        previous,
        ownerScope: input.ownerScope,
        identity: input.identity,
        collections: input.collections,
        mutationId: input.mutationId,
      }),
  );
}

export async function acknowledgeLocalAudiobookStudyDocument(input: {
  ownerScope: string;
  identity: AudiobookStudyIdentity;
  mutationId: string;
  server: AudiobookStudyServerSnapshot;
}): Promise<LocalAudiobookStudyDocument> {
  const scopeId = buildAudiobookStudyScopeId(input.identity);
  return updateStoredAudiobookStudyDocument(
    input.ownerScope,
    scopeId,
    (current) =>
      current
        ? acknowledgeAudiobookStudyMutation({
            record: current,
            mutationId: input.mutationId,
            server: input.server,
          })
        : acceptAudiobookStudyServerSnapshot({
            ownerScope: input.ownerScope,
            identity: input.identity,
            server: input.server,
          }),
  );
}

export async function storeServerAudiobookStudyDocument(input: {
  ownerScope: string;
  identity: AudiobookStudyIdentity;
  server: AudiobookStudyServerSnapshot;
}): Promise<LocalAudiobookStudyDocument> {
  const scopeId = buildAudiobookStudyScopeId(input.identity);
  return updateStoredAudiobookStudyDocument(
    input.ownerScope,
    scopeId,
    (current) =>
      current?.pending
        ? current
        : acceptAudiobookStudyServerSnapshot({
            ownerScope: input.ownerScope,
            identity: input.identity,
            server: input.server,
            previous: current,
          }),
  );
}

export function createAudiobookProgressEventId(): string {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  const random = crypto.getRandomValues(new Uint8Array(16));
  return bytesToHex(random);
}

function cacheName(ownerScope: string): string {
  return `${AUDIO_CACHE_PREFIX}-${audiobookOwnerScopeHash(ownerScope)}`;
}

function stableAudioUrl(
  ownerScope: string,
  bookId: string,
  trackId: string,
  mediaRevision: string,
): string {
  return `${OFFLINE_AUDIO_PATH}${audiobookOwnerScopeHash(ownerScope)}/${encodeURIComponent(bookId)}/${encodeURIComponent(trackId)}/${mediaRevision}`;
}

function stableCoverUrl(ownerScope: string, bookId: string): string {
  return `${OFFLINE_AUDIO_PATH}${audiobookOwnerScopeHash(ownerScope)}/cover/${encodeURIComponent(bookId)}`;
}

function isDesktopAudiobookStorageRef(storageRef: string): boolean {
  return storageRef.startsWith("lumoralingo-audiobook://download/");
}

function desktopStorageIdentity(record: AudioDownloadRecord) {
  return {
    ownerScope: record.ownerScope,
    bookId: record.parentId,
    trackId: record.resourceId,
    mediaRevision: record.mediaRevision,
  };
}

async function retainBookCover(
  ownerScope: string,
  book: DownloadChapterOptions["book"],
  cache: Cache,
): Promise<string | null> {
  if (!book.cover_image_url) return null;
  const storageRef = stableCoverUrl(ownerScope, book.id);
  if (await cache.match(storageRef)) return storageRef;
  try {
    const response = await authService.authFetch(
      resolveBackendResourceUrl(book.cover_image_url, {
        accessTokenFallback: "never",
      }),
      { cache: "no-store" },
    );
    const declaredSize = Number(response.headers.get("content-length") ?? 0);
    const contentType = response.headers.get("content-type") ?? "";
    if (
      !response.ok ||
      !contentType.toLowerCase().startsWith("image/") ||
      (declaredSize > 0 && declaredSize > MAX_CLIENT_COVER_BYTES)
    ) {
      return null;
    }
    const blob = await response.blob();
    if (blob.size > MAX_CLIENT_COVER_BYTES) return null;
    await cache.put(
      storageRef,
      new Response(blob, {
        headers: {
          "Content-Length": String(blob.size),
          "Content-Type": contentType,
        },
      }),
    );
    return storageRef;
  } catch {
    return null;
  }
}

function randomToken(): string {
  if (typeof globalThis.crypto?.randomUUID === "function") {
    return globalThis.crypto.randomUUID();
  }
  return `${Date.now()}-${Math.random().toString(36).slice(2, 12)}`;
}

async function acquireLease(key: string, ownerScope: string): Promise<string> {
  const database = await openDatabase();
  const transaction = database.transaction(LEASES_STORE, "readwrite");
  const store = transaction.objectStore(LEASES_STORE);
  const current = (await requestResult(store.get(key))) as
    DownloadLease | undefined;
  const now = Date.now();
  if (current && current.expiresAt > now) {
    transaction.abort();
    throw Object.assign(new Error("This chapter is already downloading"), {
      code: "download_in_progress",
    });
  }
  const token = randomToken();
  store.put({
    key,
    token,
    ownerScope,
    expiresAt: now + LEASE_DURATION_MS,
  } satisfies DownloadLease);
  await transactionDone(transaction);
  return token;
}

async function releaseLease(key: string, token: string): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction(LEASES_STORE, "readwrite");
  const store = transaction.objectStore(LEASES_STORE);
  const current = (await requestResult(store.get(key))) as
    DownloadLease | undefined;
  if (current?.token === token) store.delete(key);
  await transactionDone(transaction);
}

async function commitRecord(
  ownerScope: string,
  record: AudioDownloadRecord,
  isCurrent: () => boolean,
): Promise<void> {
  const database = await openDatabase();
  const transaction = database.transaction(
    [RECORDS_STORE, BINDINGS_STORE],
    "readwrite",
  );
  const bindingStore = transaction.objectStore(BINDINGS_STORE);
  const binding = (await requestResult(bindingStore.get(ownerScope))) as
    ExplicitDownloadOwnerBinding | undefined;
  // Check inside the owning transaction, after its last asynchronous read.
  // A late completion must never recreate an explicitly revoked binding.
  if (!isCurrent() || binding?.admissionRevokedAt != null) {
    transaction.abort();
    throw cancellationError();
  }
  transaction.objectStore(RECORDS_STORE).put({
    ...record,
    key: recordKey(ownerScope, record.parentId, record.resourceId),
  });
  if (!binding)
    bindingStore.put({
      schema: AUDIO_DOWNLOAD_SCHEMA_VERSION,
      ownerScope,
      establishedAt: Date.now(),
    } satisfies ExplicitDownloadOwnerBinding);
  await transactionDone(transaction);
  emitChanged();
}

function cancellationError() {
  return Object.assign(new Error("Download cancelled"), {
    name: "AbortError",
    code: "download_cancelled",
  });
}

export async function downloadAudiobookChapter({
  book,
  chapter,
  signal,
  onProgress,
}: DownloadChapterOptions): Promise<AudioDownloadRecord> {
  const ownerScope = authService.getSessionScope();
  const isCurrentRuntime = authService.captureRuntimeGuard();
  if (!ownerScope) {
    throw Object.assign(new Error("A verified account is required"), {
      code: "download_owner_unavailable",
    });
  }
  if (chapter.availability !== "available") {
    throw Object.assign(new Error("This chapter is no longer available"), {
      code: "chapter_unavailable",
    });
  }
  await admitAudiobookDownloadOwner(ownerScope);
  if (!isCurrentRuntime() || signal?.aborted) throw cancellationError();
  const key = recordKey(ownerScope, book.id, chapter.track_id);
  const taskId = `download:${book.id}:${chapter.track_id}`;
  const platform =
    typeof window !== "undefined" && window.lumoraDesktop ? "desktop" : "web";
  let lastTaskPublishedAt = 0;
  const publishTask = (
    stage: "preparing" | "downloading" | "saving",
    progress?: number,
    force = false,
  ) => {
    if (!isCurrentRuntime() || signal?.aborted) return;
    const now = Date.now();
    if (!force && now - lastTaskPublishedAt < 500) return;
    lastTaskPublishedAt = now;
    upsertAudiobookBackgroundTask({
      id: taskId,
      ownerScope,
      kind: "download",
      platform,
      sourceId: "web:audiobook-download",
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
  const leaseToken = await acquireLease(key, ownerScope);
  publishTask("preparing", 0, true);
  let storageRef: string | null = null;
  let desktopStorage = false;
  let preparedMediaRevision: string | null = null;
  try {
    if (signal?.aborted) throw cancellationError();
    onProgress?.({
      resourceId: chapter.track_id,
      status: "preparing",
      receivedBytes: 0,
      totalBytes: chapter.file_size_bytes,
    });
    const access = await prepareRssAudiobookDownload(book.id, chapter.track_id);
    preparedMediaRevision = access.media_revision;
    if (!isCurrentRuntime() || signal?.aborted) throw cancellationError();
    if (
      access.content_length === null ||
      access.content_length <= 0 ||
      access.content_length > MAX_CLIENT_AUDIO_BYTES
    ) {
      throw Object.assign(
        new Error("The chapter download cannot be verified"),
        {
          code:
            access.content_length !== null &&
            access.content_length > MAX_CLIENT_AUDIO_BYTES
              ? "download_too_large"
              : "download_verification_failed",
        },
      );
    }

    const expectedLength = access.content_length;
    const existing = await getAudiobookDownload(
      book.id,
      chapter.track_id,
      ownerScope,
    );
    if (!isCurrentRuntime() || signal?.aborted) throw cancellationError();
    if (
      existing?.mediaRevision === access.media_revision &&
      existing.byteSize === expectedLength
    )
      return existing;
    let received = 0;
    const desktop =
      typeof window === "undefined" ? undefined : window.lumoraDesktop;
    const desktopTransfer = desktop?.storeAudiobookDownload;
    if (desktopTransfer) {
      desktopStorage = true;
      const transferId = randomToken();
      const cancel = () =>
        void desktop.cancelAudiobookDownload?.({ transferId });
      signal?.addEventListener("abort", cancel, { once: true });
      try {
        const result = await desktopTransfer(
          {
            ownerScope,
            bookId: book.id,
            trackId: chapter.track_id,
            mediaRevision: access.media_revision,
            transferId,
            url: resolveBackendResourceUrl(access.download_url, {
              accessTokenFallback: "never",
            }),
            contentType: access.content_type || "audio/mpeg",
            expectedLength,
          },
          (progress) => {
            received = progress.received;
            onProgress?.({
              resourceId: chapter.track_id,
              status: "downloading",
              receivedBytes: progress.received,
              totalBytes: progress.total,
            });
            publishTask(
              "downloading",
              progress.total > 0
                ? progress.received / progress.total
                : undefined,
            );
          },
        );
        if (
          !result.ok ||
          !result.storageRef ||
          result.byteSize !== expectedLength ||
          result.sha256 !== access.media_revision
        ) {
          if (result.errorCode === "cancelled" || signal?.aborted) {
            throw cancellationError();
          }
          throw Object.assign(
            new Error("Downloaded chapter verification failed"),
            {
              code:
                result.errorCode === "account_changed"
                  ? "account_changed"
                  : "download_verification_failed",
            },
          );
        }
        storageRef = result.storageRef;
        received = result.byteSize;
      } finally {
        signal?.removeEventListener("abort", cancel);
      }
    } else {
      storageRef =
        stableAudioUrl(
          ownerScope,
          book.id,
          chapter.track_id,
          access.media_revision,
        ) + `/${leaseToken}`;
      const response = await authService.authFetch(
        resolveBackendResourceUrl(access.download_url, {
          accessTokenFallback: "never",
        }),
        { signal, cache: "no-store" },
      );
      if (!response.ok || !response.body || response.type === "opaque") {
        throw Object.assign(new Error("The chapter download failed"), {
          code: "download_transport_failed",
        });
      }
      const digest = sha256.create();
      const transformed = response.body.pipeThrough(
        new TransformStream<Uint8Array, Uint8Array>({
          transform(chunk, controller) {
            if (signal?.aborted) {
              controller.error(cancellationError());
              return;
            }
            received += chunk.byteLength;
            if (
              received > expectedLength ||
              received > MAX_CLIENT_AUDIO_BYTES
            ) {
              controller.error(
                Object.assign(
                  new Error("Downloaded chapter verification failed"),
                  { code: "download_verification_failed" },
                ),
              );
              return;
            }
            digest.update(chunk);
            onProgress?.({
              resourceId: chapter.track_id,
              status: "downloading",
              receivedBytes: received,
              totalBytes: expectedLength,
            });
            publishTask("downloading", received / expectedLength);
            controller.enqueue(chunk);
          },
        }),
      );
      const headers = new Headers(response.headers);
      headers.set("content-type", access.content_type || "audio/mpeg");
      headers.set("content-length", String(expectedLength));
      const cache = await caches.open(cacheName(ownerScope));
      await cache.put(storageRef, new Response(transformed, { headers }));
      if (!isCurrentRuntime() || signal?.aborted) throw cancellationError();
      const observedRevision = bytesToHex(digest.digest());
      if (
        observedRevision !== access.media_revision ||
        received !== expectedLength
      ) {
        await cache.delete(storageRef);
        throw Object.assign(
          new Error("Downloaded chapter verification failed"),
          { code: "download_verification_failed" },
        );
      }
    }
    if (!isCurrentRuntime() || signal?.aborted || !storageRef) {
      throw cancellationError();
    }
    const cache = await caches.open(cacheName(ownerScope));

    let transcriptRevision: string | null = null;
    let transcript: OfflineTranscriptSegment[] | null = null;
    try {
      const publication = await getRssAudiobookTranscript(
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
      // Audio completion does not depend on optional transcript retention.
    }

    publishTask("saving", 1, true);
    const artworkStorageRef = await retainBookCover(ownerScope, book, cache);
    const record: AudioDownloadRecord = {
      schema: AUDIO_DOWNLOAD_SCHEMA_VERSION,
      ownerScope,
      sourceType: "audiobook",
      resourceId: chapter.track_id,
      parentId: book.id,
      title: chapter.title,
      parentTitle: book.title,
      creator: book.author,
      language: book.language,
      artworkStorageRef,
      storageRef,
      mediaRevision: access.media_revision,
      sourceRevision: chapter.media_revision ?? null,
      byteSize: received,
      contentType: access.content_type || "audio/mpeg",
      chapterIndex: chapter.track_index,
      chapterCount: book.chapters.length,
      ...audiobookDownloadChapterMetadata(book.chapters, chapter),
      transcriptRevision,
      transcript,
      subscribed: book.subscribed,
      completedAt: Date.now(),
    };
    await commitRecord(
      ownerScope,
      record,
      () => isCurrentRuntime() && !signal?.aborted,
    );
    onProgress?.({
      resourceId: chapter.track_id,
      status: "downloading",
      receivedBytes: received,
      totalBytes: expectedLength,
    });
    return record;
  } catch (error) {
    if (storageRef && desktopStorage) {
      if (preparedMediaRevision && typeof window !== "undefined") {
        await window.lumoraDesktop
          ?.removeAudiobookDownload?.({
            ownerScope,
            bookId: book.id,
            trackId: chapter.track_id,
            mediaRevision: preparedMediaRevision,
          })
          .catch(() => undefined);
      }
    } else if (storageRef) {
      const cache = await caches.open(cacheName(ownerScope));
      await cache.delete(storageRef);
    }
    if (signal?.aborted) throw cancellationError();
    throw error;
  } finally {
    removeAudiobookBackgroundTask(ownerScope, taskId);
    await releaseLease(key, leaseToken);
  }
}

async function getOwnerBinding(
  ownerScope: string,
): Promise<ExplicitDownloadOwnerBinding | null> {
  const database = await openDatabase();
  const transaction = database.transaction(BINDINGS_STORE, "readonly");
  const binding = (await requestResult(
    transaction.objectStore(BINDINGS_STORE).get(ownerScope),
  )) as ExplicitDownloadOwnerBinding | undefined;
  await transactionDone(transaction);
  return binding?.schema === AUDIO_DOWNLOAD_SCHEMA_VERSION &&
    binding.ownerScope === ownerScope
    ? binding
    : null;
}

export async function listAudiobookDownloads(
  ownerScope = authService.getSessionScope(),
): Promise<AudioDownloadRecord[]> {
  if (!ownerScope) return [];
  const binding = await getOwnerBinding(ownerScope);
  if (binding && binding.admissionRevokedAt == null) {
    await admitAudiobookDownloadOwner(ownerScope);
  }
  const database = await openDatabase();
  const transaction = database.transaction(RECORDS_STORE, "readonly");
  const index = transaction.objectStore(RECORDS_STORE).index("ownerScope");
  const rows = (await requestResult(index.getAll(ownerScope))) as Array<
    AudioDownloadRecord & { key: string }
  >;
  await transactionDone(transaction);
  return rows.map(({ key: _key, ...record }) => record);
}

export async function getAudiobookDownload(
  bookId: string,
  trackId: string,
  ownerScope = authService.getSessionScope(),
): Promise<AudioDownloadRecord | null> {
  if (!ownerScope) return null;
  const binding = await getOwnerBinding(ownerScope);
  if (!binding || binding.admissionRevokedAt != null) return null;
  await admitAudiobookDownloadOwner(ownerScope);
  const database = await openDatabase();
  const transaction = database.transaction(RECORDS_STORE, "readonly");
  const row = (await requestResult(
    transaction
      .objectStore(RECORDS_STORE)
      .get(recordKey(ownerScope, bookId, trackId)),
  )) as (AudioDownloadRecord & { key: string }) | undefined;
  await transactionDone(transaction);
  if (!row) return null;
  const { key: _key, ...record } = row;
  const exists = isDesktopAudiobookStorageRef(record.storageRef)
    ? Boolean(
        await window.lumoraDesktop?.hasAudiobookDownload?.(
          desktopStorageIdentity(record),
        ),
      )
    : Boolean(
        await (
          await caches.open(cacheName(ownerScope))
        ).match(record.storageRef),
      );
  if (!exists) {
    await removeAudiobookDownload(bookId, trackId, ownerScope);
    return null;
  }
  return record;
}

export async function removeAudiobookDownload(
  bookId: string,
  trackId: string,
  ownerScope = authService.getSessionScope(),
): Promise<boolean> {
  if (!ownerScope) return false;
  const record = await getRecordWithoutVerification(
    bookId,
    trackId,
    ownerScope,
  );
  if (!record) return false;
  const cache = await caches.open(cacheName(ownerScope));
  if (isDesktopAudiobookStorageRef(record.storageRef)) {
    await window.lumoraDesktop?.removeAudiobookDownload?.(
      desktopStorageIdentity(record),
    );
  } else {
    await cache.delete(record.storageRef);
  }
  const database = await openDatabase();
  const transaction = database.transaction(RECORDS_STORE, "readwrite");
  transaction
    .objectStore(RECORDS_STORE)
    .delete(recordKey(ownerScope, bookId, trackId));
  await transactionDone(transaction);
  const remaining = (await listAudiobookDownloads(ownerScope)).some(
    (item) => item.parentId === bookId,
  );
  if (!remaining) await cache.delete(stableCoverUrl(ownerScope, bookId));
  emitChanged();
  return true;
}

export async function removeAudiobookBookDownloads(
  bookId: string,
  ownerScope = authService.getSessionScope(),
): Promise<number> {
  if (!ownerScope) return 0;
  const records = (await listAudiobookDownloads(ownerScope)).filter(
    (record) => record.parentId === bookId,
  );
  let removed = 0;
  for (const record of records) {
    if (await removeAudiobookDownload(bookId, record.resourceId, ownerScope)) {
      removed += 1;
    }
  }
  return removed;
}

async function getRecordWithoutVerification(
  bookId: string,
  trackId: string,
  ownerScope: string,
): Promise<AudioDownloadRecord | null> {
  const database = await openDatabase();
  const transaction = database.transaction(RECORDS_STORE, "readonly");
  const row = (await requestResult(
    transaction
      .objectStore(RECORDS_STORE)
      .get(recordKey(ownerScope, bookId, trackId)),
  )) as (AudioDownloadRecord & { key: string }) | undefined;
  await transactionDone(transaction);
  if (!row) return null;
  const { key: _key, ...record } = row;
  return record;
}

export async function getAudiobookOfflinePlaybackUrl(
  record: AudioDownloadRecord,
): Promise<string | null> {
  if (authService.getSessionScope() !== record.ownerScope) return null;
  if (!(await hasAudiobookDownloadBinding(record.ownerScope))) return null;
  await admitAudiobookDownloadOwner(record.ownerScope);
  if (isDesktopAudiobookStorageRef(record.storageRef)) {
    const exists = await window.lumoraDesktop?.hasAudiobookDownload?.(
      desktopStorageIdentity(record),
    );
    return exists ? record.storageRef : null;
  }
  const cache = await caches.open(cacheName(record.ownerScope));
  const response = await cache.match(record.storageRef);
  if (!response || response.type === "opaque") return null;
  if (navigator.serviceWorker?.controller) return record.storageRef;
  const blob = await response.blob();
  return URL.createObjectURL(blob);
}

export async function hasAudiobookDownloadBinding(
  ownerScope: string | null,
): Promise<boolean> {
  if (!ownerScope) return false;
  const binding = await getOwnerBinding(ownerScope);
  return Boolean(binding && binding.admissionRevokedAt == null);
}
