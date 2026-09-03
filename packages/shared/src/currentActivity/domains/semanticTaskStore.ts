import type {
  ActivityPlatform,
  ActivityResourceRef,
  SemanticBackgroundTaskActivity,
} from "../types";

export interface UpsertSemanticBackgroundTaskInput {
  id: string;
  domain: SemanticBackgroundTaskActivity["domain"];
  activity: SemanticBackgroundTaskActivity["activity"];
  platform: ActivityPlatform;
  sourceId: string;
  resource: ActivityResourceRef;
  stage: SemanticBackgroundTaskActivity["stage"];
  progress?: number;
  operation: SemanticBackgroundTaskActivity["operation"];
  startedAt?: string;
  updatedAt?: string;
}

type Listener = () => void;

const tasks = new Map<string, SemanticBackgroundTaskActivity>();
const listeners = new Set<Listener>();
let snapshot: readonly SemanticBackgroundTaskActivity[] = Object.freeze([]);

function nonEmpty(value: string, name: string): string {
  const normalized = value.trim();
  if (!normalized) throw new TypeError(`${name} must be non-empty.`);
  return normalized;
}

function boundedProgress(value: number | undefined): number | undefined {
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
      // Current Activity observation must never affect the task authority.
    }
  }
}

export function upsertSemanticBackgroundTask(
  input: UpsertSemanticBackgroundTaskInput,
): SemanticBackgroundTaskActivity {
  const id = nonEmpty(input.id, "id");
  const now = input.updatedAt || new Date().toISOString();
  const previous = tasks.get(id);
  const next: SemanticBackgroundTaskActivity = {
    id,
    domain: input.domain,
    activity: input.activity,
    platform: input.platform,
    sourceId: nonEmpty(input.sourceId, "sourceId"),
    resource: input.resource,
    stage: input.stage,
    progress: boundedProgress(input.progress),
    operation: input.operation,
    startedAt: previous?.startedAt || input.startedAt || now,
    updatedAt: now,
  };
  tasks.set(id, next);
  refreshSnapshot();
  return next;
}

export function removeSemanticBackgroundTask(
  taskId: string,
): SemanticBackgroundTaskActivity | undefined {
  const id = taskId.trim();
  if (!id) return undefined;
  const previous = tasks.get(id);
  if (!previous) return undefined;
  tasks.delete(id);
  refreshSnapshot();
  return previous;
}

export function getSemanticBackgroundTasks(): readonly SemanticBackgroundTaskActivity[] {
  return snapshot;
}

export function subscribeSemanticBackgroundTasks(
  listener: Listener,
): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function resetSemanticBackgroundTasks(): void {
  if (tasks.size === 0) return;
  tasks.clear();
  refreshSnapshot();
}
