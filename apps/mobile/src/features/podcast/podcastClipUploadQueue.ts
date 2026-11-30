import {
  authService,
  AuthRuntimeChangedError,
  podcastReviewApi,
  type PodcastClipPlanConfirmResponse,
  type PodcastRecentClipRequest,
} from "@lumoralingo/api";
import type {
  PreparedRecentPodcastClip,
  RecentPodcastClipSaveResult,
} from "@lumoralingo/shared";
import { Directory, File, Paths } from "expo-file-system";
import { CryptoDigestAlgorithm, digestStringAsync } from "expo-crypto";

import { mobileMMKV, mobileStorage } from "../../lib/mmkvStorage";
import { getActiveMobilePersistenceScope } from "../../lib/persistenceScope";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import { exportDownloadedPodcastClip } from "./media3Audio";

type PendingPodcastClipUpload = {
  byteSize?: number;
  clipId?: number;
  recent?: { episodeId: number; request: PodcastRecentClipRequest };
  createdAt: string;
  endSeconds: number;
  fileName?: string;
  lastError?: string;
  outputUri?: string;
  sourceSha256?: string;
  sourceUri: string;
  startSeconds: number;
};

export type PodcastClipUploadSyncResult = {
  created: number;
  pending: number;
  uploaded: number;
};
const KEY_PREFIX = "podcast-clip-upload-outbox:v1:";
const flushes = new Map<string, Promise<PodcastClipUploadSyncResult>>();
const flushListeners = new Set<(scopeKey: string) => void>();
const erasedScopes = new Set<string>();
const saves = new Map<string, Promise<RecentPodcastClipSaveResult>>();

function entryKey(entry: PendingPodcastClipUpload) {
  return entry.recent
    ? `recent:${entry.recent.request.capture_id}`
    : `clip:${entry.clipId}`;
}
function eraseOutputs(entries: PendingPodcastClipUpload[]) {
  for (const entry of entries) {
    if (entry.outputUri && entry.outputUri !== entry.sourceUri) {
      try {
        const output = new File(entry.outputUri);
        if (output.exists) output.delete();
      } catch {
        /* An acknowledged file is no longer pending work. */
      }
    }
  }
}
export async function purgePodcastClipUploadScope(scope: string) {
  erasedScopes.add(scope);
  await flushes.get(scope)?.catch(() => undefined);
  eraseOutputs(readQueue(scope));
  mobileStorage.removeItem(storageKey(scope));
}
function storageKey(scopeKey: string) {
  return `${KEY_PREFIX}${scopeKey}`;
}
function readQueue(scopeKey: string): PendingPodcastClipUpload[] {
  const raw = mobileStorage.getItem(storageKey(scopeKey));
  if (!raw) return [];
  try {
    const value = JSON.parse(raw);
    return Array.isArray(value) ? value : [];
  } catch {
    return [];
  }
}
function writeQueue(scopeKey: string, entries: PendingPodcastClipUpload[]) {
  if (erasedScopes.has(scopeKey)) {
    eraseOutputs(entries);
    return;
  }
  if (!entries.length) mobileStorage.removeItem(storageKey(scopeKey));
  else mobileStorage.setItem(storageKey(scopeKey), JSON.stringify(entries));
}
function updateEntry(
  scopeKey: string,
  original: PendingPodcastClipUpload,
  next: PendingPodcastClipUpload | null,
) {
  const key = entryKey(original);
  const entries = readQueue(scopeKey).filter(
    (entry) => entryKey(entry) !== key,
  );
  if (next) entries.push(next);
  writeQueue(scopeKey, entries);
}
async function assertScope(scopeKey: string, runtimeCurrent: () => boolean) {
  const scope = await getActiveMobilePersistenceScope();
  if (
    !runtimeCurrent() ||
    scope.scopeId !== scopeKey ||
    erasedScopes.has(scopeKey)
  )
    throw new AuthRuntimeChangedError();
}
async function prepare(entry: PendingPodcastClipUpload) {
  if (entry.outputUri && entry.sourceSha256 && new File(entry.outputUri).exists)
    return entry;
  if (entry.recent || entry.clipId == null)
    throw new Error("Prepared Podcast Clip is missing.");
  const exported = await exportDownloadedPodcastClip({
    clipId: entry.clipId,
    sourceUri: entry.sourceUri,
    startSeconds: entry.startSeconds,
    endSeconds: entry.endSeconds,
  });
  return {
    ...entry,
    byteSize: exported.byteSize,
    fileName: exported.fileName,
    lastError: undefined,
    outputUri: exported.uri,
    sourceSha256: exported.sourceSha256,
  };
}

async function flushNow(
  scopeKey: string,
): Promise<PodcastClipUploadSyncResult> {
  const runtimeCurrent = authService.captureRuntimeGuard();
  const initial = readQueue(scopeKey);
  let uploaded = 0;
  for (const entry of initial) {
    let prepared = entry;
    try {
      await assertScope(scopeKey, runtimeCurrent);
      prepared = await prepare(entry);
      await assertScope(scopeKey, runtimeCurrent);
      // Persist the prepared file before either network operation. A crash may
      // retry create/upload, but must never recapture or lose the upload input.
      updateEntry(scopeKey, entry, prepared);
      if (prepared.recent && prepared.clipId == null) {
        const clip = await podcastReviewApi.createRecentClip(
          prepared.recent.episodeId,
          prepared.recent.request,
        );
        await assertScope(scopeKey, runtimeCurrent);
        prepared = { ...prepared, clipId: clip.id };
        updateEntry(scopeKey, entry, prepared);
      }
      if (prepared.clipId == null) throw new Error("Missing Clip identity");
      await assertScope(scopeKey, runtimeCurrent);
      await podcastReviewApi.uploadClipAsset(
        prepared.clipId,
        new File(prepared.outputUri!) as unknown as Blob,
        prepared.sourceSha256!,
        prepared.fileName || `clip-${prepared.clipId}.m4a`,
      );
      await assertScope(scopeKey, runtimeCurrent);
      updateEntry(scopeKey, entry, null);
      eraseOutputs([prepared]);
      uploaded += 1;
    } catch (error) {
      if (!runtimeCurrent() || erasedScopes.has(scopeKey)) break;
      const diagnostics = reportMobileActionFailure(error, {
        operation: "podcast.clip_asset.sync",
        severity: "warning",
      });
      updateEntry(scopeKey, entry, {
        ...prepared,
        lastError: diagnostics.code || diagnostics.category,
      });
    }
  }
  return {
    created: initial.length,
    pending: readQueue(scopeKey).length,
    uploaded,
  };
}
export function flushPendingPodcastClipUploads(
  scopeKey: string,
): Promise<PodcastClipUploadSyncResult> {
  const existing = flushes.get(scopeKey);
  if (existing) return existing;
  const promise = flushNow(scopeKey).finally(() => {
    if (flushes.get(scopeKey) === promise) {
      flushes.delete(scopeKey);
      for (const listener of flushListeners) listener(scopeKey);
    }
  });
  flushes.set(scopeKey, promise);
  for (const listener of flushListeners) listener(scopeKey);
  return promise;
}

export async function materializePodcastClipUploads({
  result,
  scopeKey,
  sourceUri,
}: {
  result: PodcastClipPlanConfirmResponse;
  scopeKey: string;
  sourceUri: string;
}): Promise<PodcastClipUploadSyncResult> {
  const runtimeCurrent = authService.captureRuntimeGuard();
  await assertScope(scopeKey, runtimeCurrent);
  const current = readQueue(scopeKey);
  const byKey = new Map(current.map((entry) => [entryKey(entry), entry]));
  let created = 0;
  for (const clip of result.clips) {
    if (clip.status === "ready_new" || clip.asset_id != null) continue;
    const key = `clip:${clip.id}`;
    if (!byKey.has(key)) created += 1;
    byKey.set(key, {
      ...(byKey.get(key) || {}),
      clipId: clip.id,
      createdAt: new Date().toISOString(),
      endSeconds: clip.end_seconds,
      sourceUri,
      startSeconds: clip.start_seconds,
    });
  }
  writeQueue(scopeKey, [...byKey.values()]);
  const synced = await flushPendingPodcastClipUploads(scopeKey);
  return { ...synced, created };
}

export function saveRecentPodcastClip(
  clip: PreparedRecentPodcastClip,
): Promise<RecentPodcastClipSaveResult> {
  const runtimeCurrent = authService.captureRuntimeGuard();
  const save = async (): Promise<RecentPodcastClipSaveResult> => {
    const { scopeId } = await getActiveMobilePersistenceScope();
    await assertScope(scopeId, runtimeCurrent);
    const key = `recent:${clip.request.capture_id}`;
    const existing = readQueue(scopeId).find(
      (entry) => entryKey(entry) === key,
    );
    if (
      existing &&
      JSON.stringify(existing.recent?.request) !== JSON.stringify(clip.request)
    )
      throw new Error("Capture already queued with different content");
    if (!existing) {
      const scopeDirectory = await digestStringAsync(
        CryptoDigestAlgorithm.SHA256,
        scopeId,
      );
      await assertScope(scopeId, runtimeCurrent);
      const directory = new Directory(
        Paths.document,
        "podcast-clip-outbox",
        scopeDirectory,
      );
      directory.create({ intermediates: true, idempotent: true });
      const output = new File(directory, `${clip.request.capture_id}.wav`);
      output.create({ overwrite: true });
      output.write(clip.wav);
      try {
        writeQueue(scopeId, [
          ...readQueue(scopeId),
          {
            recent: { episodeId: clip.episodeId, request: clip.request },
            createdAt: new Date().toISOString(),
            sourceUri: "",
            outputUri: output.uri,
            fileName: `${clip.request.capture_id}.wav`,
            sourceSha256: clip.request.source_sha256,
            byteSize: clip.wav.length,
            startSeconds: clip.request.start_seconds,
            endSeconds: clip.request.end_seconds,
          },
        ]);
      } catch (error) {
        output.delete();
        throw error;
      }
    }
    await flushPendingPodcastClipUploads(scopeId);
    await assertScope(scopeId, runtimeCurrent);
    return {
      status: readQueue(scopeId).some((entry) => entryKey(entry) === key)
        ? "pending"
        : "saved",
    };
  };
  const key = `${authService.getSessionScope()}:${clip.request.capture_id}`;
  const existing = saves.get(key);
  if (existing) return existing;
  const operation = save().finally(() => {
    if (saves.get(key) === operation) saves.delete(key);
  });
  saves.set(key, operation);
  return operation;
}
export function getPendingPodcastClipUploadCount(scopeKey: string) {
  return readQueue(scopeKey).length;
}

export function getPodcastClipUploadStatus(scopeKey: string) {
  return {
    scopeKey,
    pending: getPendingPodcastClipUploadCount(scopeKey),
    activeSync: flushes.get(scopeKey) ?? null,
  };
}

export function subscribePodcastClipUploadStatus(
  scopeKey: string,
  onChange: () => void,
) {
  const key = storageKey(scopeKey);
  const stored = mobileMMKV.addOnValueChangedListener((changedKey) => {
    if (changedKey === key) onChange();
  });
  const flush = (changedScope: string) => {
    if (changedScope === scopeKey) onChange();
  };
  flushListeners.add(flush);
  return () => {
    stored.remove();
    flushListeners.delete(flush);
  };
}
