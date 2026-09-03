import type {
  ActivityPlatform,
  ActivityResourceRef,
  PodcastBackgroundTaskActivity,
  PodcastBackgroundTaskStage,
} from "../types";

export interface UpsertPodcastBackgroundTaskInput {
  id: string;
  kind: "download" | "transcription";
  platform: ActivityPlatform;
  sourceId: string;
  resource: ActivityResourceRef;
  stage: PodcastBackgroundTaskStage;
  progress?: number;
  operation?: "download" | "transcribe" | "retranscribe";
  startedAt?: string;
  updatedAt?: string;
}

type Listener = () => void;

const tasks = new Map<string, PodcastBackgroundTaskActivity>();
const listeners = new Set<Listener>();
let snapshot: readonly PodcastBackgroundTaskActivity[] = Object.freeze([]);

function nonEmpty(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized) throw new TypeError(`${name} must be non-empty.`);
  return normalized;
}

function progress(value: number | undefined): number | undefined {
  if (value === undefined) return undefined;
  if (!Number.isFinite(value)) throw new TypeError("progress must be finite.");
  return Math.max(0, Math.min(1, value));
}

function refreshSnapshot(): void {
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
      // Activity observation must never affect the task authority.
    }
  }
}

export function upsertPodcastBackgroundTask(
  input: UpsertPodcastBackgroundTaskInput,
): PodcastBackgroundTaskActivity {
  const id = nonEmpty(input.id, "id");
  const now = input.updatedAt || new Date().toISOString();
  const previous = tasks.get(id);
  const next: PodcastBackgroundTaskActivity = {
    id,
    kind: input.kind,
    platform: input.platform,
    sourceId: nonEmpty(input.sourceId, "sourceId"),
    resource: input.resource,
    stage: input.stage,
    progress: progress(input.progress),
    operation: input.operation,
    startedAt: previous?.startedAt || input.startedAt || now,
    updatedAt: now,
  };
  tasks.set(id, next);
  refreshSnapshot();
  return next;
}

export function removePodcastBackgroundTask(
  taskId: string,
): PodcastBackgroundTaskActivity | undefined {
  const id = taskId.trim();
  if (!id) return undefined;
  const previous = tasks.get(id);
  if (!previous) return undefined;
  tasks.delete(id);
  refreshSnapshot();
  return previous;
}

export function getPodcastBackgroundTasks(): readonly PodcastBackgroundTaskActivity[] {
  return snapshot;
}

export function subscribePodcastBackgroundTasks(
  listener: Listener,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetPodcastBackgroundTasks(): void {
  if (tasks.size === 0) return;
  tasks.clear();
  refreshSnapshot();
}
