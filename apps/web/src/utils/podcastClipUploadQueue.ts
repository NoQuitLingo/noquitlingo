import {
  podcastReviewApi,
  type PodcastReviewClipResponse,
} from "@lumoralingo/api";
import { createStore, del, entries, set } from "idb-keyval";

import { buildScopedStorageKey } from "./podcastOfflineScope";
import {
  cutPodcastClip,
  PODCAST_CLIP_UPLOAD_EXTENSION,
  sha256PodcastClip,
} from "./podcastClipAudio";

const pendingStore = createStore(
  "lumoralingo-podcast-clip-v1",
  "pending-clip-uploads",
);
const OUTBOX_KEY_BASE = "podcast-clip-upload";
const outboxEvents = new EventTarget();
let flushInFlight: Promise<{ uploaded: number; pending: number }> | null = null;

export interface PendingPodcastClipUpload {
  key: string;
  clipId: number;
  episodeId: number;
  candidateKey: string;
  sourceSha256: string;
  audio: Blob;
  createdAt: string;
  attemptCount: number;
  lastError: string | null;
}

function currentOutboxPrefix(): string {
  return `${buildScopedStorageKey(OUTBOX_KEY_BASE)}:`;
}

function pendingKey(clipId: number): string {
  return `${currentOutboxPrefix()}${clipId}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message
    ? error.message
    : "Clip sync failed";
}

function notifyOutboxChanged() {
  outboxEvents.dispatchEvent(new Event("change"));
}

export async function listPendingPodcastClipUploads(): Promise<
  PendingPodcastClipUpload[]
> {
  const prefix = currentOutboxPrefix();
  const rows = await entries<string, PendingPodcastClipUpload>(pendingStore);
  return rows
    .filter(([key]) => key.startsWith(prefix))
    .map(([, value]) => value)
    .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
}

export function subscribePendingPodcastClipUploads(
  listener: () => void,
): () => void {
  outboxEvents.addEventListener("change", listener);
  return () => outboxEvents.removeEventListener("change", listener);
}

async function persistPendingUpload(
  value: Omit<PendingPodcastClipUpload, "key">,
): Promise<PendingPodcastClipUpload> {
  const record = { ...value, key: pendingKey(value.clipId) };
  await set(record.key, record, pendingStore);
  notifyOutboxChanged();
  return record;
}

async function uploadPendingRecord(
  record: PendingPodcastClipUpload,
): Promise<boolean> {
  try {
    await podcastReviewApi.uploadClipAsset(
      record.clipId,
      record.audio,
      record.sourceSha256,
      `podcast-clip-${record.clipId}.${PODCAST_CLIP_UPLOAD_EXTENSION}`,
    );
    await del(record.key, pendingStore);
    notifyOutboxChanged();
    return true;
  } catch (error) {
    await set(
      record.key,
      {
        ...record,
        attemptCount: record.attemptCount + 1,
        lastError: errorMessage(error),
      } satisfies PendingPodcastClipUpload,
      pendingStore,
    );
    notifyOutboxChanged();
    return false;
  }
}

async function flushPendingPodcastClipUploadsNow(): Promise<{
  uploaded: number;
  pending: number;
}> {
  if (typeof navigator !== "undefined" && !navigator.onLine) {
    return {
      uploaded: 0,
      pending: (await listPendingPodcastClipUploads()).length,
    };
  }
  const pending = await listPendingPodcastClipUploads();
  let uploaded = 0;
  for (const record of pending) {
    if (await uploadPendingRecord(record)) uploaded += 1;
  }
  return {
    uploaded,
    pending: (await listPendingPodcastClipUploads()).length,
  };
}

export function flushPendingPodcastClipUploads(): Promise<{
  uploaded: number;
  pending: number;
}> {
  if (flushInFlight) return flushInFlight;
  const promise = flushPendingPodcastClipUploadsNow().finally(() => {
    if (flushInFlight === promise) flushInFlight = null;
  });
  flushInFlight = promise;
  return promise;
}

export async function materializePodcastClipUploads({
  audioUrl,
  clips,
}: {
  audioUrl: string;
  clips: PodcastReviewClipResponse[];
}): Promise<{ created: number; uploaded: number; pending: number }> {
  const pendingClipIds = new Set(
    (await listPendingPodcastClipUploads()).map((record) => record.clipId),
  );
  let created = 0;
  for (const clip of clips) {
    if (clip.status === "ready_new" || clip.status === "scheduled") {
      continue;
    }
    if (pendingClipIds.has(clip.id)) continue;
    const audio = await cutPodcastClip({
      audioUrl,
      startSeconds: clip.start_seconds,
      endSeconds: clip.end_seconds,
    });
    const sourceSha256 = await sha256PodcastClip(audio);
    await persistPendingUpload({
      clipId: clip.id,
      episodeId: clip.episode_id,
      candidateKey: clip.candidate_key,
      sourceSha256,
      audio,
      createdAt: new Date().toISOString(),
      attemptCount: 0,
      lastError: null,
    });
    pendingClipIds.add(clip.id);
    created += 1;
  }
  const synced = await flushPendingPodcastClipUploads();
  return {
    created,
    ...synced,
  };
}
