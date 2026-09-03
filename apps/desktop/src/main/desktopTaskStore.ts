import { existsSync, readFileSync } from "node:fs";
import {
  mkdir as mkdirAsync,
  writeFile as writeFileAsync,
} from "node:fs/promises";
import type {
  DesktopTaskCategory,
  DesktopTaskInput,
  DesktopTaskRecord,
  DesktopTaskStatus,
  DesktopTaskSummary,
} from "../shared/ipc";

interface DesktopTaskStoreOptions {
  getUserDataPath: () => string;
  getDesktopTasksPath: () => string;
  logDesktop: (message: string) => void;
}

const PERSIST_DEBOUNCE_MS = 120;

function sanitizeTaskStatus(value: unknown): DesktopTaskStatus | null {
  if (value === "in_progress" || value === "error" || value === "done") {
    return value;
  }
  return null;
}

function sanitizeTaskCategory(value: unknown): DesktopTaskCategory | null {
  if (value === "download" || value === "transcript") {
    return value;
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function sanitizeTaskInput(raw: unknown): DesktopTaskInput | null {
  if (!isRecord(raw)) {
    return null;
  }

  const id = typeof raw.id === "string" ? raw.id.trim() : "";
  const title = typeof raw.title === "string" ? raw.title.trim() : "";
  const detail = typeof raw.detail === "string" ? raw.detail.trim() : "";
  const category = sanitizeTaskCategory(raw.category);
  const status = sanitizeTaskStatus(raw.status);

  if (!id || !title || !category || !status) {
    return null;
  }

  return {
    id,
    title: title.slice(0, 200),
    category,
    status,
    detail: detail.slice(0, 200),
  };
}

function toTaskRecord(input: DesktopTaskInput): DesktopTaskRecord {
  return {
    ...input,
    updatedAt: new Date().toISOString(),
  };
}

export function createDesktopTaskStore({
  getUserDataPath,
  getDesktopTasksPath,
  logDesktop,
}: DesktopTaskStoreOptions) {
  let tasks = new Map<string, DesktopTaskRecord>();
  let summary: DesktopTaskSummary = { running: 0, failed: 0 };
  let persistTimer: ReturnType<typeof setTimeout> | null = null;

  const recomputeSummary = (): void => {
    let running = 0;
    let failed = 0;

    for (const task of tasks.values()) {
      if (task.status === "in_progress") {
        running += 1;
      } else if (task.status === "error") {
        failed += 1;
      }
    }

    summary = { running, failed };
  };

  const persistNow = async (): Promise<void> => {
    try {
      await mkdirAsync(getUserDataPath(), { recursive: true });
      const payload = Array.from(tasks.values());
      await writeFileAsync(
        getDesktopTasksPath(),
        JSON.stringify(payload, null, 2),
        "utf8",
      );
    } catch (error) {
      logDesktop(
        `Failed to persist desktop tasks: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  };

  const persist = (): void => {
    if (persistTimer) {
      clearTimeout(persistTimer);
    }

    persistTimer = setTimeout(() => {
      persistTimer = null;
      void persistNow();
    }, PERSIST_DEBOUNCE_MS);
  };

  const restore = (): void => {
    try {
      const taskPath = getDesktopTasksPath();
      if (!existsSync(taskPath)) {
        tasks = new Map<string, DesktopTaskRecord>();
        recomputeSummary();
        return;
      }

      const raw = readFileSync(taskPath, "utf8");
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) {
        tasks = new Map<string, DesktopTaskRecord>();
        recomputeSummary();
        return;
      }

      const next = new Map<string, DesktopTaskRecord>();
      for (const item of parsed) {
        const sanitized = sanitizeTaskInput(item);
        if (!sanitized) {
          continue;
        }
        const updatedAt =
          typeof item?.updatedAt === "string" && item.updatedAt.trim()
            ? item.updatedAt
            : new Date().toISOString();
        next.set(sanitized.id, {
          ...sanitized,
          updatedAt,
        });
      }

      tasks = next;
      recomputeSummary();
    } catch (error) {
      logDesktop(
        `Failed to restore desktop tasks: ${error instanceof Error ? error.message : String(error)}`,
      );
      tasks = new Map<string, DesktopTaskRecord>();
      recomputeSummary();
    }
  };

  const upsert = (rawTask: unknown): boolean => {
    const task = sanitizeTaskInput(rawTask);
    if (!task) {
      return false;
    }

    tasks.set(task.id, toTaskRecord(task));
    recomputeSummary();
    persist();
    return true;
  };

  const remove = (rawTaskId: unknown): boolean => {
    if (typeof rawTaskId !== "string") {
      return false;
    }

    const taskId = rawTaskId.trim();
    if (!taskId) {
      return false;
    }

    const removed = tasks.delete(taskId);
    if (removed) {
      recomputeSummary();
      persist();
    }
    return removed;
  };

  const clear = (): void => {
    tasks.clear();
    recomputeSummary();
    persist();
  };

  const list = (): DesktopTaskRecord[] => {
    return Array.from(tasks.values()).sort((a, b) =>
      b.updatedAt < a.updatedAt ? -1 : b.updatedAt > a.updatedAt ? 1 : 0,
    );
  };

  const getSummary = (): DesktopTaskSummary => summary;

  return {
    restore,
    upsert,
    remove,
    clear,
    list,
    getSummary,
  };
}
