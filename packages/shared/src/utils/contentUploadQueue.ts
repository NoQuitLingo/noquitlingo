import type {
  ContentUpload,
  ContentUploadStatus,
  ContentUploadWaitOptions,
} from "@lumoralingo/api";

export interface ContentUploadQueueSource {
  name: string;
}

export type ContentUploadQueuePhase =
  "waiting" | "uploading" | ContentUploadStatus;

export interface ContentUploadQueueItem {
  id: string;
  name: string;
  phase: ContentUploadQueuePhase;
  attempt: number;
  retryable: boolean;
  upload?: ContentUpload;
  failure?: unknown;
}

export interface ContentUploadQueueSnapshot {
  items: readonly ContentUploadQueueItem[];
  totalCount: number;
  activeCount: number;
  finishedCount: number;
  readyCount: number;
  failedCount: number;
  isActive: boolean;
}

export type ContentUploadQueueExecutor<
  TSource extends ContentUploadQueueSource,
> = (
  source: TSource,
  options: ContentUploadWaitOptions,
) => Promise<ContentUpload>;

export interface ContentUploadQueueBatchResult {
  failedCount: number;
  readyCount: number;
}

export interface ContentUploadQueueOptions {
  onBatchSettled?: (result: ContentUploadQueueBatchResult) => void;
}

type InternalContentUploadQueueItem<TSource> = ContentUploadQueueItem & {
  source: TSource;
};

type ActiveRun = {
  id: string;
  attempt: number;
  generation: number;
  controller: AbortController;
};

const TERMINAL_PHASES: ReadonlySet<ContentUploadQueuePhase> = new Set([
  "ready",
  "failed",
  "removed",
]);

const EMPTY_SNAPSHOT: ContentUploadQueueSnapshot = Object.freeze({
  items: Object.freeze([]),
  totalCount: 0,
  activeCount: 0,
  finishedCount: 0,
  readyCount: 0,
  failedCount: 0,
  isActive: false,
});

function isRetryableFailure(failure: unknown): boolean {
  if (!failure || typeof failure !== "object") return true;
  const candidate = failure as {
    name?: unknown;
    retryable?: unknown;
    status?: unknown;
  };
  if (candidate.name === "AbortError") return false;
  if (typeof candidate.retryable === "boolean") return candidate.retryable;

  const status = Number(candidate.status ?? Number.NaN);
  if (!Number.isFinite(status)) return true;
  if (status === 408 || status === 429 || status >= 500) return true;
  return ![400, 401, 403, 404, 409, 413, 415, 422].includes(status);
}

function buildSnapshot<TSource extends ContentUploadQueueSource>(
  entries: readonly InternalContentUploadQueueItem<TSource>[],
): ContentUploadQueueSnapshot {
  if (entries.length === 0) return EMPTY_SNAPSHOT;

  const items = entries.map(({ source: _source, ...item }) => item);
  const readyCount = items.filter((item) => item.phase === "ready").length;
  const failedCount = items.filter(
    (item) => item.phase === "failed" || item.phase === "removed",
  ).length;
  const finishedCount = readyCount + failedCount;
  const activeCount = items.length - finishedCount;

  return {
    items,
    totalCount: items.length,
    activeCount,
    finishedCount,
    readyCount,
    failedCount,
    isActive: activeCount > 0,
  };
}

/**
 * In-memory, account-scoped upload coordinator. It deliberately runs one file at
 * a time because the backend's default admission policy permits one active
 * upload per account. Platform adapters own file selection and presentation.
 */
export class ContentUploadQueue<TSource extends ContentUploadQueueSource> {
  private readonly executor: ContentUploadQueueExecutor<TSource>;
  private readonly onBatchSettled?: ContentUploadQueueOptions["onBatchSettled"];
  private readonly listeners = new Set<() => void>();
  private entries: InternalContentUploadQueueItem<TSource>[] = [];
  private snapshot: ContentUploadQueueSnapshot = EMPTY_SNAPSHOT;
  private activeRun: ActiveRun | null = null;
  private batchActive = false;
  private batchFailedCount = 0;
  private batchReadyCount = 0;
  private generation = 0;
  private nextId = 1;

  constructor(
    executor: ContentUploadQueueExecutor<TSource>,
    options: ContentUploadQueueOptions = {},
  ) {
    this.executor = executor;
    this.onBatchSettled = options.onBatchSettled;
  }

  readonly getSnapshot = (): ContentUploadQueueSnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  enqueue(sources: readonly TSource[]): readonly string[] {
    if (sources.length === 0) return [];
    this.startBatch();
    const ids = sources.map(() => `content-upload-${this.nextId++}`);
    this.entries = [
      ...this.entries,
      ...sources.map((source, index) => ({
        id: ids[index],
        name: source.name,
        phase: "waiting" as const,
        attempt: 0,
        retryable: false,
        source,
      })),
    ];
    this.publish();
    this.pump();
    return ids;
  }

  retry(id: string): boolean {
    const entry = this.entries.find((item) => item.id === id);
    if (!entry || entry.phase !== "failed" || !entry.retryable) return false;
    this.startBatch();
    this.replaceEntry(id, (item) => ({
      ...item,
      phase: "waiting",
      retryable: false,
      upload: undefined,
      failure: undefined,
    }));
    this.pump();
    return true;
  }

  retryAll(): number {
    const retried = this.entries.filter(
      (item) => item.phase === "failed" && item.retryable,
    ).length;
    if (retried === 0) return 0;

    this.startBatch();
    this.entries = this.entries.map((item) => {
      if (item.phase !== "failed" || !item.retryable) return item;
      return {
        ...item,
        phase: "waiting",
        retryable: false,
        upload: undefined,
        failure: undefined,
      };
    });
    this.publish();
    this.pump();
    return retried;
  }

  clearSettled(): void {
    const nextEntries = this.entries.filter(
      (item) => !TERMINAL_PHASES.has(item.phase),
    );
    if (nextEntries.length === this.entries.length) return;
    this.entries = nextEntries;
    this.publish();
  }

  reset(): void {
    this.generation += 1;
    this.activeRun?.controller.abort();
    this.activeRun = null;
    this.batchActive = false;
    this.batchFailedCount = 0;
    this.batchReadyCount = 0;
    this.entries = [];
    this.publish();
  }

  private startBatch(): void {
    if (this.batchActive) return;
    this.batchActive = true;
    this.batchFailedCount = 0;
    this.batchReadyCount = 0;
  }

  private settleBatch(): void {
    if (!this.batchActive) return;
    this.batchActive = false;
    const result = Object.freeze({
      failedCount: this.batchFailedCount,
      readyCount: this.batchReadyCount,
    });
    this.batchFailedCount = 0;
    this.batchReadyCount = 0;
    this.onBatchSettled?.(result);
  }

  private publish(): void {
    this.snapshot = buildSnapshot(this.entries);
    this.listeners.forEach((listener) => listener());
  }

  private replaceEntry(
    id: string,
    update: (
      item: InternalContentUploadQueueItem<TSource>,
    ) => InternalContentUploadQueueItem<TSource>,
  ): void {
    let changed = false;
    this.entries = this.entries.map((item) => {
      if (item.id !== id) return item;
      changed = true;
      return update(item);
    });
    if (changed) this.publish();
  }

  private isCurrentRun(run: ActiveRun): boolean {
    return (
      this.activeRun === run &&
      this.generation === run.generation &&
      !run.controller.signal.aborted
    );
  }

  private applyUploadUpdate(
    run: ActiveRun,
    upload: ContentUpload,
    settled = false,
  ): boolean {
    if (!this.isCurrentRun(run)) return false;
    if (TERMINAL_PHASES.has(upload.status) && !settled) return false;
    this.replaceEntry(run.id, (item) => ({
      ...item,
      phase: upload.status,
      retryable:
        upload.status === "failed" ? Boolean(upload.error?.retryable) : false,
      upload,
      failure: undefined,
    }));
    return true;
  }

  private pump(): void {
    if (this.activeRun) return;
    const entry = this.entries.find((item) => item.phase === "waiting");
    if (!entry) {
      this.settleBatch();
      return;
    }

    const run: ActiveRun = {
      id: entry.id,
      attempt: entry.attempt + 1,
      generation: this.generation,
      controller: new AbortController(),
    };
    this.activeRun = run;
    this.replaceEntry(entry.id, (item) => ({
      ...item,
      phase: "uploading",
      attempt: run.attempt,
      retryable: false,
      upload: undefined,
      failure: undefined,
    }));
    void this.execute(entry.source, run);
  }

  private async execute(source: TSource, run: ActiveRun): Promise<void> {
    try {
      const upload = await this.executor(source, {
        signal: run.controller.signal,
        onUpdate: (nextUpload) => this.applyUploadUpdate(run, nextUpload),
        ...(this.onBatchSettled
          ? { mutationNotification: "none" as const }
          : {}),
      });
      if (this.applyUploadUpdate(run, upload, true)) {
        if (upload.status === "ready") this.batchReadyCount += 1;
        else if (TERMINAL_PHASES.has(upload.status)) this.batchFailedCount += 1;
      }
    } catch (failure) {
      if (!this.isCurrentRun(run)) return;
      this.replaceEntry(run.id, (item) => ({
        ...item,
        phase: "failed",
        retryable: isRetryableFailure(failure),
        upload: undefined,
        failure,
      }));
      this.batchFailedCount += 1;
    } finally {
      if (this.activeRun === run) this.activeRun = null;
      this.pump();
    }
  }
}
