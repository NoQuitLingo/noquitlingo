import type { ActivityPlatform, ActivityResourceRef } from "../types";

export type AudiobookBackgroundTaskStage =
  "preparing" | "downloading" | "queued" | "transcribing" | "saving";

export interface AudiobookBackgroundTaskActivity {
  id: string;
  ownerScope: string;
  kind: "download" | "transcription";
  platform: ActivityPlatform;
  sourceId: string;
  resource: ActivityResourceRef;
  stage: AudiobookBackgroundTaskStage;
  progress?: number;
  startedAt: string;
  updatedAt: string;
}

export interface UpsertAudiobookBackgroundTaskInput {
  id: string;
  ownerScope: string;
  kind: AudiobookBackgroundTaskActivity["kind"];
  platform: ActivityPlatform;
  sourceId: string;
  resource: ActivityResourceRef;
  stage: AudiobookBackgroundTaskStage;
  progress?: number;
  startedAt?: string;
  updatedAt?: string;
}

type Listener = () => void;

const tasks = new Map<string, AudiobookBackgroundTaskActivity>();
const listeners = new Set<Listener>();
let snapshot: readonly AudiobookBackgroundTaskActivity[] = Object.freeze([]);

function required(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized) throw new TypeError(`${name} must be non-empty.`);
  return normalized;
}

function boundedProgress(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value)) throw new TypeError("progress must be finite.");
  return Math.max(0, Math.min(1, value));
}

function refresh(): void {
  snapshot = Object.freeze(
    Array.from(tasks.values()).sort(
      (left, right) =>
        Date.parse(right.updatedAt) - Date.parse(left.updatedAt) ||
        (left.id < right.id ? -1 : left.id > right.id ? 1 : 0),
    ),
  );
  for (const listener of Array.from(listeners)) {
    try {
      listener();
    } catch {
      // Observation must never affect the download/transcription authority.
    }
  }
}

export function upsertAudiobookBackgroundTask(
  input: UpsertAudiobookBackgroundTaskInput,
): AudiobookBackgroundTaskActivity {
  const ownerScope = required(input.ownerScope, "ownerScope");
  const id = required(input.id, "id");
  const key = `${ownerScope}\u0000${id}`;
  const now = input.updatedAt || new Date().toISOString();
  const previous = tasks.get(key);
  const nextProgress = boundedProgress(input.progress);
  if (
    previous &&
    previous.kind === input.kind &&
    previous.platform === input.platform &&
    previous.sourceId === input.sourceId.trim() &&
    previous.stage === input.stage &&
    previous.progress === nextProgress &&
    previous.resource.type === input.resource.type &&
    previous.resource.id === input.resource.id &&
    previous.resource.title === input.resource.title &&
    previous.resource.sourceId === input.resource.sourceId &&
    previous.resource.sourceTitle === input.resource.sourceTitle
  ) {
    return previous;
  }
  const next: AudiobookBackgroundTaskActivity = {
    id,
    ownerScope,
    kind: input.kind,
    platform: input.platform,
    sourceId: required(input.sourceId, "sourceId"),
    resource: input.resource,
    stage: input.stage,
    progress: nextProgress,
    startedAt: previous?.startedAt || input.startedAt || now,
    updatedAt: now,
  };
  tasks.set(key, next);
  refresh();
  return next;
}

export function removeAudiobookBackgroundTask(
  ownerScope: string,
  taskId: string,
): AudiobookBackgroundTaskActivity | undefined {
  const key = `${ownerScope.trim()}\u0000${taskId.trim()}`;
  const previous = tasks.get(key);
  if (!previous) return undefined;
  tasks.delete(key);
  refresh();
  return previous;
}

export function removeAudiobookBackgroundTasksForOwner(
  ownerScope: string,
): void {
  const normalized = ownerScope.trim();
  let changed = false;
  for (const [key, task] of tasks) {
    if (task.ownerScope !== normalized) continue;
    tasks.delete(key);
    changed = true;
  }
  if (changed) refresh();
}

export function getAudiobookBackgroundTasks(): readonly AudiobookBackgroundTaskActivity[] {
  return snapshot;
}

export function subscribeAudiobookBackgroundTasks(
  listener: Listener,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetAudiobookBackgroundTasks(): void {
  if (tasks.size === 0) return;
  tasks.clear();
  refresh();
}
