import { bytesToHex } from "@noble/hashes/utils.js";
import { authService } from "@noquitlingo/api";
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
} from "@noquitlingo/shared";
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
  isAudioDownloadRecord,
  isLocalAudiobookProgressRecord,
  restoreAudiobookStudyDocument,
  stageAudiobookStudyMutation,
} from "@noquitlingo/shared";
import {
  removeAudiobookBackgroundTask,
  upsertAudiobookBackgroundTask,
} from "@noquitlingo/shared/current-activity";

import {
  getRssAudiobookTranscript,
  getRssAudiobookMediaAccess,
  refreshRssAudiobookChapterMedia,
} from "../api/audiobook";
import { resolveBackendResourceUrl } from "./mediaUrl";
import { audiobookOwnerScopeHash } from "../services/audiobookOwnerFence";

const DATABASE_NAME = "noquitlingo-audio-downloads-v1";
const DATABASE_VERSION = 3;
const RECORDS_STORE = "records";
const BINDINGS_STORE = "bindings";
const LEASES_STORE = "leases";
const PROGRESS_STORE = "progress";
const STUDY_STORE = "study";
const COVER_CACHE_PREFIX = "audiobook-covers-v1";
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
    ? new BroadcastChannel("noquitlingo-audio-downloads-v1")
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

export function supportsAudiobookDownloads(): boolean {
  return (
    typeof window !== "undefined" &&
    typeof window.noQuitLingoDesktop?.storeAudiobookDownload === "function"
  );
}

const coverObjectUrls = new Map<string, { ownerScope: string; url: string }>();

function revokeCoverObjectUrls(ownerScope: string) {
  for (const [key, entry] of coverObjectUrls) {
    if (entry.ownerScope !== ownerScope) continue;
    URL.revokeObjectURL(entry.url);
    coverObjectUrls.delete(key);
  }
}

async function withRetainedCover(
  record: AudioDownloadRecord,
): Promise<AudioDownloadRecord> {
  if (!record.artworkStorageRef) return record;
  const key = `${record.ownerScope}\u0000${record.artworkStorageRef}`;
  let entry = coverObjectUrls.get(key);
  if (!entry) {
    const isCurrent = authService.captureRuntimeGuard();
    try {
      const response = await (
        await caches.open(cacheName(record.ownerScope))
      ).match(record.artworkStorageRef);
      const blob = response ? await response.blob() : null;
      if (
        !blob ||
        !isCurrent() ||
        authService.getSessionScope() !== record.ownerScope
      )
        return { ...record, artworkStorageRef: null };
      entry = coverObjectUrls.get(key);
      if (!entry) {
        entry = {
          ownerScope: record.ownerScope,
          url: URL.createObjectURL(blob),
        };
        coverObjectUrls.set(key, entry);
      }
    } catch {
      return { ...record, artworkStorageRef: null };
    }
  }
  return { ...record, artworkStorageRef: entry.url };
}

export async function admitAudiobookDownloadOwner(
  ownerScope: string | null,
): Promise<void> {
  if (
    !supportsAudiobookDownloads() ||
    !ownerScope ||
    authService.getSessionScope() !== ownerScope
  )
    return;
  await window.noQuitLingoDesktop?.admitAudiobookDownloadOwner?.({
    ownerScope,
  });
}

async function setOwnerAdmission(
  ownerScope: string,
  admitted: boolean,
  isCurrent?: () => boolean,
): Promise<boolean> {
  const database = await openDatabase();
  const transaction = database.transaction(BINDINGS_STORE, "readwrite");
  const store = transaction.objectStore(BINDINGS_STORE);
  const binding = (await requestResult(store.get(ownerScope))) as
    ExplicitDownloadOwnerBinding | undefined;
  if (admitted && (!binding || !isCurrent?.())) {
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
  if (
    !supportsAudiobookDownloads() ||
    !ownerScope ||
    authService.getSessionScope() !== ownerScope
  )
    return false;
  const isCurrent = authService.captureRuntimeGuard();
  const restored = await setOwnerAdmission(ownerScope, true, isCurrent).catch(
    () => false,
  );
  if (!isCurrent()) return false;
  if (restored) await admitAudiobookDownloadOwner(ownerScope);
  return restored && isCurrent();
}

export async function revokeAudiobookDownloadOwnerAdmission(
  ownerScope: string | null,
): Promise<void> {
  if (!ownerScope) return;
  revokeCoverObjectUrls(ownerScope);
  const desktop =
    typeof window === "undefined" ? undefined : window.noQuitLingoDesktop;
  await Promise.all([
    desktop?.revokeAudiobookDownloadOwner?.({ ownerScope }),
    setOwnerAdmission(ownerScope, false).catch(() => false),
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
  const current =
    stored === undefined
      ? null
      : studyWithoutKey(
          restoreAudiobookStudyDocument(stored, ownerScope, scopeId),
        );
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
  return stored === undefined
    ? null
    : studyWithoutKey(
        restoreAudiobookStudyDocument(stored, ownerScope, scopeId),
      );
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
  return `${COVER_CACHE_PREFIX}-${audiobookOwnerScopeHash(ownerScope)}`;
}

function stableCoverUrl(ownerScope: string, bookId: string): string {
  return `/__noquitlingo_desktop_audiobook_cover/${audiobookOwnerScopeHash(ownerScope)}/${encodeURIComponent(bookId)}`;
}

function isDesktopAudiobookStorageRef(storageRef: string): boolean {
  return storageRef.startsWith("noquitlingo-audiobook://download/");
}

function desktopStorageIdentity(record: AudioDownloadRecord) {
  return {
    ownerScope: record.ownerScope,
    bookId: record.parentId,
    trackId: record.resourceId,
    sourceRevision: record.sourceRevision || "",
  };
}

async function retainBookCover(
  ownerScope: string,
  book: DownloadChapterOptions["book"],
  signal: AbortSignal | undefined,
  assertCurrent: () => void,
): Promise<string | null> {
  if (!book.cover_image_url || typeof caches === "undefined") return null;
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  try {
    assertCurrent();
    const cache = await caches.open(cacheName(ownerScope));
    const storageRef = stableCoverUrl(ownerScope, book.id);
    const existing = await cache.match(storageRef);
    assertCurrent();
    if (existing) return storageRef;
    const coverUrl = new URL(
      resolveBackendResourceUrl(book.cover_image_url, {
        accessTokenFallback: "never",
      }),
    );
    const backendOrigin = new URL(
      resolveBackendResourceUrl("/api/content/audiobook/library", {
        accessTokenFallback: "never",
      }),
    ).origin;
    if (
      coverUrl.origin !== backendOrigin ||
      coverUrl.username ||
      coverUrl.password
    )
      return null;
    const response = await authService.authFetch(coverUrl.href, {
      signal,
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
    });
    reader = response.body?.getReader();
    assertCurrent();
    const rawLength = response.headers.get("content-length");
    const declaredSize = rawLength === null ? null : Number(rawLength);
    const contentType = response.headers.get("content-type") ?? "";
    if (
      !response.ok ||
      !reader ||
      !contentType.toLowerCase().startsWith("image/") ||
      (rawLength !== null &&
        (!/^\d+$/.test(rawLength) ||
          !Number.isSafeInteger(declaredSize) ||
          declaredSize! <= 0 ||
          declaredSize! > MAX_CLIENT_COVER_BYTES))
    )
      return null;
    const chunks: Uint8Array<ArrayBuffer>[] = [];
    let size = 0;
    for (;;) {
      const next = await reader.read();
      assertCurrent();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > MAX_CLIENT_COVER_BYTES) return null;
      chunks.push(new Uint8Array(next.value));
    }
    if (size <= 0 || (declaredSize !== null && size !== declaredSize))
      return null;
    await cache.put(
      storageRef,
      new Response(new Blob(chunks, { type: contentType }), {
        headers: {
          "Content-Length": String(size),
          "Content-Type": contentType,
        },
      }),
    );
    assertCurrent();
    return storageRef;
  } catch {
    assertCurrent();
    return null;
  } finally {
    await reader?.cancel().catch(() => undefined);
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
  const desktop =
    typeof window === "undefined" ? undefined : window.noQuitLingoDesktop;
  const desktopTransfer = desktop?.storeAudiobookDownload;
  if (!desktopTransfer)
    throw Object.assign(new Error("Audiobook downloads require Desktop"), {
      code: "download_unsupported",
    });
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
      platform: "desktop",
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
  let sourceRevision: string | null = null;
  let recordCommitted = false;
  const assertCurrent = () => {
    if (
      !isCurrentRuntime() ||
      signal?.aborted ||
      authService.getSessionScope() !== ownerScope
    )
      throw cancellationError();
  };
  try {
    if (signal?.aborted) throw cancellationError();
    onProgress?.({
      resourceId: chapter.track_id,
      status: "preparing",
      receivedBytes: 0,
      totalBytes: chapter.file_size_bytes,
    });
    let access = await getRssAudiobookMediaAccess(book.id, chapter.track_id, {
      signal,
    });
    sourceRevision = access.source_revision;
    if (!isCurrentRuntime() || signal?.aborted) throw cancellationError();
    const existing = await getAudiobookDownload(
      book.id,
      chapter.track_id,
      ownerScope,
    );
    if (!isCurrentRuntime() || signal?.aborted) throw cancellationError();
    if (existing?.sourceRevision === access.source_revision) return existing;
    let received = 0;
    let localSha256 = "";
    let contentType = "audio/mpeg";
    const transferId = randomToken();
    const cancel = () => void desktop.cancelAudiobookDownload?.({ transferId });
    signal?.addEventListener("abort", cancel, { once: true });
    try {
      const transfer = () =>
        desktopTransfer(
          {
            ownerScope,
            bookId: book.id,
            trackId: chapter.track_id,
            sourceRevision: access.source_revision,
            transferId,
            sourceUrl: resolveBackendResourceUrl(access.download_source_url, {
              accessTokenFallback: "never",
            }),
          },
          (progress) => {
            if (!isCurrentRuntime() || signal?.aborted) return;
            onProgress?.({
              resourceId: chapter.track_id,
              status: "downloading",
              receivedBytes: progress.received,
              totalBytes: progress.total,
            });
            publishTask(
              "downloading",
              progress.total && progress.total > 0
                ? progress.received / progress.total
                : undefined,
            );
          },
        );
      let result = await transfer();
      if (result.ok && result.storageRef) storageRef = result.storageRef;
      if (!isCurrentRuntime() || signal?.aborted) throw cancellationError();
      if (result.errorCode === "source_unavailable") {
        const previous = access;
        access = await refreshRssAudiobookChapterMedia(
          book.id,
          chapter.track_id,
          { signal },
        );
        if (!isCurrentRuntime() || signal?.aborted) throw cancellationError();
        sourceRevision = access.source_revision;
        if (
          access.audio_url !== previous.audio_url ||
          access.source_revision !== previous.source_revision
        )
          result = await transfer();
      }
      if (result.ok && result.storageRef) storageRef = result.storageRef;
      if (!isCurrentRuntime() || signal?.aborted) throw cancellationError();
      if (
        !result.ok ||
        !storageRef ||
        !isDesktopAudiobookStorageRef(storageRef) ||
        typeof result.byteSize !== "number" ||
        !Number.isSafeInteger(result.byteSize) ||
        result.byteSize <= 0 ||
        result.byteSize > MAX_CLIENT_AUDIO_BYTES ||
        typeof result.sha256 !== "string" ||
        !/^[a-f\d]{64}$/i.test(result.sha256)
      ) {
        if (result.errorCode === "cancelled") throw cancellationError();
        throw Object.assign(new Error("Audiobook download failed"), {
          code:
            result.errorCode === "account_changed"
              ? "account_changed"
              : result.errorCode === "network_failed" ||
                  result.errorCode === "source_unavailable"
                ? "download_transport_failed"
                : "download_verification_failed",
        });
      }
      received = result.byteSize;
      localSha256 = result.sha256;
      contentType = result.contentType || "audio/mpeg";
    } finally {
      signal?.removeEventListener("abort", cancel);
    }
    if (!isCurrentRuntime() || signal?.aborted || !storageRef) {
      throw cancellationError();
    }
    let transcriptRevision: string | null = null;
    let transcriptLanguage: string | null = null;
    let transcript: OfflineTranscriptSegment[] | null = null;
    try {
      const publication = await getRssAudiobookTranscript(
        book.id,
        chapter.track_id,
        { signal },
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
      // Audio completion does not depend on optional transcript retention.
    }

    publishTask("saving", 1, true);
    assertCurrent();
    const artworkStorageRef = await retainBookCover(
      ownerScope,
      book,
      signal,
      assertCurrent,
    );
    assertCurrent();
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
      mediaRevision: localSha256,
      sourceRevision: access.source_revision,
      byteSize: received,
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
    await commitRecord(
      ownerScope,
      record,
      () => isCurrentRuntime() && !signal?.aborted,
    );
    recordCommitted = true;
    assertCurrent();
    onProgress?.({
      resourceId: chapter.track_id,
      status: "downloading",
      receivedBytes: received,
      totalBytes: received,
    });
    if (
      isCurrentRuntime() &&
      existing?.sourceRevision &&
      existing.sourceRevision !== record.sourceRevision
    )
      await desktop
        .removeAudiobookDownload?.(desktopStorageIdentity(existing))
        .catch(() => undefined);
    return record;
  } catch (error) {
    // Main fences pre-publication work. A retired renderer must not delete a
    // successor's same-identity file after A → B → A, or undo a committed record.
    if (!recordCommitted && isCurrentRuntime() && storageRef && sourceRevision)
      await desktop
        .removeAudiobookDownload?.({
          ownerScope,
          bookId: book.id,
          trackId: chapter.track_id,
          sourceRevision,
        })
        .catch(() => undefined);
    if (signal?.aborted) throw cancellationError();
    throw error;
  } finally {
    if (isCurrentRuntime()) removeAudiobookBackgroundTask(ownerScope, taskId);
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
  if (
    !supportsAudiobookDownloads() ||
    !ownerScope ||
    authService.getSessionScope() !== ownerScope
  )
    return [];
  const isCurrent = authService.captureRuntimeGuard();
  const binding = await getOwnerBinding(ownerScope);
  if (!isCurrent()) return [];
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
  if (!isCurrent()) return [];
  const records = await Promise.all(
    rows
      .map(({ key: _key, ...record }) => record)
      .filter(
        (record) =>
          isAudioDownloadRecord(record) &&
          isDesktopAudiobookStorageRef(record.storageRef),
      )
      .map(withRetainedCover),
  );
  return isCurrent() ? records : [];
}

export async function getAudiobookDownload(
  bookId: string,
  trackId: string,
  ownerScope = authService.getSessionScope(),
): Promise<AudioDownloadRecord | null> {
  if (
    !supportsAudiobookDownloads() ||
    !ownerScope ||
    authService.getSessionScope() !== ownerScope
  )
    return null;
  const isCurrent = authService.captureRuntimeGuard();
  const binding = await getOwnerBinding(ownerScope);
  if (!isCurrent() || !binding || binding.admissionRevokedAt != null)
    return null;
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
  if (
    !isCurrent() ||
    !isAudioDownloadRecord(record) ||
    !isDesktopAudiobookStorageRef(record.storageRef)
  )
    return null;
  const exists = await window.noQuitLingoDesktop?.hasAudiobookDownload?.(
    desktopStorageIdentity(record),
  );
  if (!isCurrent()) return null;
  if (!exists) {
    await removeAudiobookDownload(bookId, trackId, ownerScope);
    return null;
  }
  const retained = await withRetainedCover(record);
  return isCurrent() ? retained : null;
}

export async function removeAudiobookDownload(
  bookId: string,
  trackId: string,
  ownerScope = authService.getSessionScope(),
): Promise<boolean> {
  if (!supportsAudiobookDownloads() || !ownerScope) return false;
  const record = await getRecordWithoutVerification(
    bookId,
    trackId,
    ownerScope,
  );
  if (!record) return false;
  const cache = await caches.open(cacheName(ownerScope));
  if (isDesktopAudiobookStorageRef(record.storageRef)) {
    await window.noQuitLingoDesktop?.removeAudiobookDownload?.(
      desktopStorageIdentity(record),
    );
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
  if (!remaining) {
    const coverKey = `${ownerScope}\u0000${stableCoverUrl(ownerScope, bookId)}`;
    const objectUrl = coverObjectUrls.get(coverKey);
    if (objectUrl) URL.revokeObjectURL(objectUrl.url);
    coverObjectUrls.delete(coverKey);
    await cache.delete(stableCoverUrl(ownerScope, bookId));
  }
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
  if (
    !supportsAudiobookDownloads() ||
    authService.getSessionScope() !== record.ownerScope ||
    !isDesktopAudiobookStorageRef(record.storageRef)
  )
    return null;
  const isCurrent = authService.captureRuntimeGuard();
  if (!(await hasAudiobookDownloadBinding(record.ownerScope)) || !isCurrent())
    return null;
  await admitAudiobookDownloadOwner(record.ownerScope);
  const exists = await window.noQuitLingoDesktop?.hasAudiobookDownload?.(
    desktopStorageIdentity(record),
  );
  return isCurrent() && exists ? record.storageRef : null;
}

export async function hasAudiobookDownloadBinding(
  ownerScope: string | null,
): Promise<boolean> {
  if (
    !supportsAudiobookDownloads() ||
    !ownerScope ||
    ownerScope !== authService.getSessionScope()
  )
    return false;
  const isCurrent = authService.captureRuntimeGuard();
  const binding = await getOwnerBinding(ownerScope);
  return Boolean(isCurrent() && binding && binding.admissionRevokedAt == null);
}
