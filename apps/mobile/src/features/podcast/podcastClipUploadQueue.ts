import {
  podcastReviewApi,
  type PodcastClipPlanConfirmResponse,
} from "@lumoralingo/api";
import { File } from "expo-file-system";

import { mobileStorage } from "../../lib/mmkvStorage";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";
import { exportDownloadedPodcastClip } from "./media3Audio";

type PendingPodcastClipUpload = {
  byteSize?: number;
  clipId: number;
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
const erasedScopes = new Set<string>();

function eraseOutputs(entries: PendingPodcastClipUpload[]) {
  for (const entry of entries) {
    if (entry.outputUri && entry.outputUri !== entry.sourceUri) {
      const output = new File(entry.outputUri);
      if (output.exists) output.delete();
    }
  }
}
export async function purgePodcastClipUploadScope(scope: string) {
  const entries = readQueue(scope);
  erasedScopes.add(scope);
  await flushes.get(scope)?.catch(() => undefined);
  eraseOutputs(entries);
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
  if (entries.length === 0) {
    mobileStorage.removeItem(storageKey(scopeKey));
    return;
  }
  mobileStorage.setItem(storageKey(scopeKey), JSON.stringify(entries));
}

async function prepare(entry: PendingPodcastClipUpload) {
  if (
    entry.outputUri &&
    entry.sourceSha256 &&
    new File(entry.outputUri).exists
  ) {
    return entry;
  }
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

async function uploadPrepared(entry: PendingPodcastClipUpload) {
  const file = new File(entry.outputUri!);
  if (!file.exists) throw new Error("Prepared Podcast Clip is missing.");
  await podcastReviewApi.uploadClipAsset(
    entry.clipId,
    file as unknown as Blob,
    entry.sourceSha256!,
    entry.fileName || `clip-${entry.clipId}.m4a`,
  );
  try {
    file.delete();
  } catch {
    // The immutable server copy is authoritative after a successful upload.
  }
}

async function flushNow(
  scopeKey: string,
): Promise<PodcastClipUploadSyncResult> {
  const initial = readQueue(scopeKey);
  const pending: PendingPodcastClipUpload[] = [];
  let uploaded = 0;
  for (const entry of initial) {
    let prepared = entry;
    try {
      prepared = await prepare(entry);
      await uploadPrepared(prepared);
      uploaded += 1;
    } catch (error) {
      const diagnostics = reportMobileActionFailure(error, {
        operation: "podcast.clip_asset.sync",
        severity: "warning",
      });
      pending.push({
        ...prepared,
        lastError: diagnostics.code || diagnostics.category,
      });
    }
    writeQueue(scopeKey, [
      ...pending,
      ...initial.slice(uploaded + pending.length),
    ]);
  }
  writeQueue(scopeKey, pending);
  return { created: initial.length, pending: pending.length, uploaded };
}

export function flushPendingPodcastClipUploads(
  scopeKey: string,
): Promise<PodcastClipUploadSyncResult> {
  const existing = flushes.get(scopeKey);
  if (existing) return existing;
  const promise = flushNow(scopeKey).finally(() => {
    if (flushes.get(scopeKey) === promise) flushes.delete(scopeKey);
  });
  flushes.set(scopeKey, promise);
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
  const current = readQueue(scopeKey);
  const byClipId = new Map(current.map((entry) => [entry.clipId, entry]));
  let created = 0;
  for (const clip of result.clips) {
    if (clip.status === "ready_new" || clip.asset_id != null) continue;
    if (!byClipId.has(clip.id)) created += 1;
    byClipId.set(clip.id, {
      ...(byClipId.get(clip.id) || {}),
      clipId: clip.id,
      createdAt: new Date().toISOString(),
      endSeconds: clip.end_seconds,
      sourceUri,
      startSeconds: clip.start_seconds,
    });
  }
  writeQueue(scopeKey, [...byClipId.values()]);
  const synced = await flushPendingPodcastClipUploads(scopeKey);
  return { ...synced, created };
}

export function getPendingPodcastClipUploadCount(scopeKey: string) {
  return readQueue(scopeKey).length;
}
