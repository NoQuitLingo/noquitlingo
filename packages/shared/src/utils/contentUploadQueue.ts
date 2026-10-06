import type {
  ContentUpload,
  ContentUploadInputKind,
  ContentUploadKind,
  ContentUploadSession,
  ContentUploadStatus,
  ContentUploadWaitOptions,
} from "@lumoralingo/api";

export interface ContentUploadQueueSource {
  name: string;
  contentKind?: ContentUploadKind;
  inputKind?: ContentUploadInputKind;
  totalSizeBytes?: number;
}

export type ContentUploadQueuePhase =
  | "waiting"
  | "uploading"
  | "paused"
  | "checking"
  | "reselect"
  | "canceled"
  | "expired"
  | ContentUploadStatus;

export interface ContentUploadQueueItem {
  id: string;
  name: string;
  phase: ContentUploadQueuePhase;
  attempt: number;
  retryable: boolean;
  contentKind: ContentUploadKind;
  inputKind: ContentUploadInputKind;
  totalSizeBytes: number;
  committedSizeBytes: number;
  session?: ContentUploadSession;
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

export interface ContentUploadQueueExecutionOptions extends ContentUploadWaitOptions {
  session?: ContentUploadSession;
  onSession?: (session: ContentUploadSession) => void;
  onProgress?: (committedSizeBytes: number, totalSizeBytes: number) => void;
  onPhase?: (phase: "uploading" | "checking" | "indexing") => void;
}

export type ContentUploadQueueExecutor<
  TSource extends ContentUploadQueueSource,
> = (
  source: TSource,
  options: ContentUploadQueueExecutionOptions,
) => Promise<ContentUpload>;

export type ContentUploadQueueSessionCanceler = (
  session: ContentUploadSession,
  options: { signal?: AbortSignal },
) => Promise<ContentUploadSession>;

export interface ContentUploadQueueBatchResult {
  failedCount: number;
  readyCount: number;
}

export interface ContentUploadQueueOptions {
  onBatchSettled?: (result: ContentUploadQueueBatchResult) => void;
  cancelSession?: ContentUploadQueueSessionCanceler;
}

type InternalContentUploadQueueItem<TSource> = ContentUploadQueueItem & {
  source: TSource;
};

type ActiveRun = {
  id: string;
  attempt: number;
  generation: number;
  controller: AbortController;
  intent: "run" | "pause" | "cancel";
};

const TERMINAL_PHASES: ReadonlySet<ContentUploadQueuePhase> = new Set([
  "ready",
  "failed",
  "removed",
  "canceled",
  "expired",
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
  const failedCount = items.filter((item) =>
    ["failed", "removed", "expired"].includes(item.phase),
  ).length;
  const finishedCount = items.filter((item) =>
    TERMINAL_PHASES.has(item.phase),
  ).length;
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
  private readonly cancelSession?: ContentUploadQueueSessionCanceler;
  private readonly listeners = new Set<() => void>();
  private entries: InternalContentUploadQueueItem<TSource>[] = [];
  private snapshot: ContentUploadQueueSnapshot = EMPTY_SNAPSHOT;
  private activeRun: ActiveRun | null = null;
  private readonly pendingCancels = new Set<string>();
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
    this.cancelSession = options.cancelSession;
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
        contentKind: source.contentKind ?? "reading",
        inputKind: source.inputKind ?? "file",
        totalSizeBytes:
          typeof source.totalSizeBytes === "number" &&
          Number.isFinite(source.totalSizeBytes)
            ? Math.max(0, source.totalSizeBytes)
            : 0,
        committedSizeBytes: 0,
        source,
      })),
    ];
    this.publish();
    this.pump();
    return ids;
  }

  reattach(sessions: readonly ContentUploadSession[]): readonly string[] {
    const knownSessionIds = new Set(
      this.entries.map((entry) => entry.session?.session_id).filter(Boolean),
    );
    const pending = sessions.filter(
      (session) => !knownSessionIds.has(session.session_id),
    );
    if (pending.length === 0) return [];
    this.startBatch();
    const ids = pending.map(() => `content-upload-${this.nextId++}`);
    this.entries = [
      ...this.entries,
      ...pending.map((session, index) => {
        const uploadPhase = session.upload?.status;
        const phase: ContentUploadQueuePhase =
          session.status === "receiving"
            ? "reselect"
            : session.status === "finalizing"
              ? "checking"
              : session.status === "linked" && uploadPhase
                ? uploadPhase
                : session.status === "linked"
                  ? "checking"
                  : session.status;
        const source = {
          name: session.name,
          contentKind: session.content_kind,
          inputKind: session.input_kind,
          totalSizeBytes: session.total_size_bytes,
        } as TSource;
        return {
          id: ids[index],
          name: session.name,
          phase,
          attempt: 0,
          retryable: Boolean(session.error?.retryable),
          contentKind: session.content_kind,
          inputKind: session.input_kind,
          totalSizeBytes: session.total_size_bytes,
          committedSizeBytes: session.received_size_bytes,
          session,
          upload: session.upload ?? undefined,
          source,
        };
      }),
    ];
    this.publish();
    this.pump();
    return ids;
  }

  reselect(id: string, source: TSource): boolean {
    const entry = this.entries.find((item) => item.id === id);
    if (!entry || entry.phase !== "reselect") return false;
    if (
      entry.session &&
      ((source.contentKind ?? "reading") !== entry.session.content_kind ||
        (source.inputKind ?? "file") !== entry.session.input_kind)
    ) {
      return false;
    }
    this.replaceEntry(id, (item) => ({
      ...item,
      name: source.name,
      phase: "waiting",
      contentKind:
        item.session?.content_kind ?? source.contentKind ?? item.contentKind,
      inputKind: item.session?.input_kind ?? source.inputKind ?? item.inputKind,
      totalSizeBytes: source.totalSizeBytes ?? item.totalSizeBytes,
      source,
    }));
    this.pump();
    return true;
  }

  pause(id: string): boolean {
    const run = this.activeRun;
    const entry = this.entries.find((item) => item.id === id);
    if (
      !run ||
      run.id !== id ||
      !entry ||
      (entry.contentKind !== "audiobook" && entry.contentKind !== "comic") ||
      entry.phase !== "uploading"
    ) {
      return false;
    }
    run.intent = "pause";
    this.replaceEntry(id, (item) => ({ ...item, phase: "paused" }));
    run.controller.abort();
    return true;
  }

  resume(id: string): boolean {
    const entry = this.entries.find((item) => item.id === id);
    if (!entry || entry.phase !== "paused") return false;
    this.startBatch();
    this.replaceEntry(id, (item) => ({
      ...item,
      phase: "waiting",
      retryable: false,
      failure: undefined,
    }));
    this.pump();
    return true;
  }

  async cancel(id: string): Promise<boolean> {
    const entry = this.entries.find((item) => item.id === id);
    if (!entry || TERMINAL_PHASES.has(entry.phase)) return false;
    if (entry.session && !this.cancelSession) return false;

    const generation = this.generation;
    // Keep batch settlement and the next intake behind the cancellation reply.
    // Aborting the executor may otherwise settle first and hide a failed cancel.
    this.pendingCancels.add(id);
    const run = this.activeRun?.id === id ? this.activeRun : null;
    if (run) {
      run.intent = "cancel";
      run.controller.abort();
    }
    this.replaceEntry(id, (item) => ({
      ...item,
      phase: "canceled",
      retryable: false,
      failure: undefined,
    }));
    try {
      if (entry.session && this.cancelSession) {
        const session = await this.cancelSession(entry.session, {});
        if (generation !== this.generation) return false;
        this.replaceEntry(id, (item) => ({ ...item, session }));
      }
    } catch (failure) {
      if (generation !== this.generation) return false;
      this.replaceEntry(id, (item) => ({
        ...item,
        phase: "failed",
        retryable: isRetryableFailure(failure),
        failure,
      }));
      this.batchFailedCount += 1;
    } finally {
      if (generation === this.generation) {
        this.pendingCancels.delete(id);
        this.pump();
      }
    }
    return true;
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
      ...(item.session?.status === "failed"
        ? { session: undefined, committedSizeBytes: 0 }
        : {}),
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
        ...(item.session?.status === "failed"
          ? { session: undefined, committedSizeBytes: 0 }
          : {}),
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
    this.pendingCancels.clear();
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

  private applyProgressUpdate(
    run: ActiveRun,
    committedSizeBytes: number,
    totalSizeBytes: number,
  ): void {
    if (!this.isCurrentRun(run)) return;
    const total = Math.max(0, Number(totalSizeBytes) || 0);
    const committed = Math.min(
      total || Number.MAX_SAFE_INTEGER,
      Math.max(0, Number(committedSizeBytes) || 0),
    );
    this.replaceEntry(run.id, (item) => ({
      ...item,
      phase: "uploading",
      totalSizeBytes: total,
      committedSizeBytes: committed,
    }));
  }

  private applyPhaseUpdate(
    run: ActiveRun,
    phase: "uploading" | "checking" | "indexing",
  ): void {
    if (!this.isCurrentRun(run)) return;
    this.replaceEntry(run.id, (item) => ({ ...item, phase }));
  }

  private applySessionUpdate(
    run: ActiveRun,
    session: ContentUploadSession,
  ): void {
    if (!this.isCurrentRun(run)) return;
    let phase: ContentUploadQueuePhase | undefined;
    if (session.status === "receiving") phase = "uploading";
    else if (session.status === "finalizing") phase = "checking";
    else if (session.status === "linked") {
      const uploadStatus = session.upload?.status;
      phase =
        uploadStatus === "indexing"
          ? "indexing"
          : uploadStatus === "queued" || uploadStatus === "validating"
            ? "checking"
            : undefined;
    } else if (session.status === "failed") phase = "failed";
    else if (session.status === "canceled") phase = "canceled";
    else if (session.status === "expired") phase = "expired";
    this.replaceEntry(run.id, (item) => ({
      ...item,
      ...(phase ? { phase } : {}),
      session,
      contentKind: session.content_kind,
      inputKind: session.input_kind,
      totalSizeBytes: session.total_size_bytes,
      committedSizeBytes: session.received_size_bytes,
      upload: session.upload ?? item.upload,
      retryable: session.error?.retryable ?? item.retryable,
    }));
  }

  private pump(): void {
    if (this.activeRun || this.pendingCancels.size > 0) return;
    const entry = this.entries.find(
      (item) =>
        item.phase === "waiting" ||
        (Boolean(item.session) &&
          (item.phase === "checking" || item.phase === "indexing")),
    );
    if (!entry) {
      if (this.entries.some((item) => !TERMINAL_PHASES.has(item.phase))) return;
      this.settleBatch();
      return;
    }

    const run: ActiveRun = {
      id: entry.id,
      attempt: entry.attempt + 1,
      generation: this.generation,
      controller: new AbortController(),
      intent: "run",
    };
    this.activeRun = run;
    this.replaceEntry(entry.id, (item) => ({
      ...item,
      phase: item.phase === "waiting" ? "uploading" : item.phase,
      attempt: run.attempt,
      retryable: false,
      upload: undefined,
      failure: undefined,
    }));
    void this.execute(entry.source, run);
  }

  private async execute(source: TSource, run: ActiveRun): Promise<void> {
    try {
      const currentEntry = this.entries.find((item) => item.id === run.id);
      const upload = await this.executor(source, {
        signal: run.controller.signal,
        session: currentEntry?.session,
        onUpdate: (nextUpload) => this.applyUploadUpdate(run, nextUpload),
        onSession: (session) => this.applySessionUpdate(run, session),
        onProgress: (committed, total) =>
          this.applyProgressUpdate(run, committed, total),
        onPhase: (phase) => this.applyPhaseUpdate(run, phase),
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
