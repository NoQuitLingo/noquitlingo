import {
  runWithRequestDeadline,
  type ContentAnchor,
  type ContentProgressRequest,
  type ContentProgressResponse,
} from "@lumoralingo/api";
import {
  ContentActivityBuffer,
  notifyContentProgressChanged,
  acknowledgeReadingProgressOutbox,
  readReadingProgressOutbox,
  writeReadingProgressOutbox,
  type ReadingProgressBinding,
  type ReadingProgressSnapshot,
  type ContentProgressSourceType,
  type StorageAdapter,
  type ReadingBookmarkWriter,
} from "@lumoralingo/shared";

import { reportWebActionFailure } from "./actionFailureReporting";
import { trackEvent } from "./analyticsTracker";
import { getWebReadingProgressStorage } from "./webReadingProgressStorage";

const IDLE_THRESHOLD_MS = 30000;
const PROGRESS_DEBOUNCE_MS = 1000;
const ACTIVITY_FLUSH_INTERVAL_MS = 30000;

interface ArticleSentence {
  text?: string;
}

interface ReadingArticle {
  id?: string;
  source_id?: string;
  source_type?: string;
  title?: string;
  sentences?: Array<string | ArticleSentence>;
}

interface ReadingApiClient {
  post: (
    path: string,
    payload: Record<string, unknown>,
    options?: RequestInit,
  ) => Promise<unknown>;
  put: (
    path: string,
    payload: Record<string, unknown>,
    options?: RequestInit,
  ) => Promise<unknown>;
}

function getStorage(): StorageAdapter | null {
  try {
    return typeof window === "undefined"
      ? null
      : getWebReadingProgressStorage();
  } catch {
    return null;
  }
}

function getErrorStatus(error: unknown): number | null {
  const maybeStatus = (error as { status?: unknown })?.status;
  if (typeof maybeStatus === "number") {
    return maybeStatus;
  }
  const responseStatus = (error as { response?: { status?: unknown } })
    ?.response?.status;
  return typeof responseStatus === "number" ? responseStatus : null;
}

function normalizeAnchor(anchor: unknown): ContentAnchor | null {
  const candidate = anchor as Partial<ContentAnchor> | null | undefined;
  if (
    !candidate ||
    (candidate.kind !== "sentence" && candidate.kind !== "page") ||
    !Number.isFinite(candidate.index)
  ) {
    return null;
  }
  return {
    kind: candidate.kind,
    index: Math.max(0, Math.floor(candidate.index ?? 0)),
  };
}

export default class ReadingTracker {
  private api: ReadingApiClient;
  private sourceType: string;
  private sourceId: string;
  private title: string;
  private currentAnchor: ContentAnchor | null = null;
  private progressDirty = false;
  private progressTimer: ReturnType<typeof setTimeout> | null = null;
  private activityTimer: ReturnType<typeof setInterval> | null = null;
  private idleTimer: ReturnType<typeof setTimeout> | null = null;
  private activeStartTime = Date.now();
  private totalActiveMs = 0;
  private readonly activityBuffer = new ContentActivityBuffer();
  private activeUntil = Date.now() + IDLE_THRESHOLD_MS;
  private isActive = true;
  private disposed = false;
  private progressSuppressed = false;
  private wordClickCount = 0;
  private progressWriteChain: Promise<void> = Promise.resolve();
  private readonly binding: ReadingProgressBinding;
  private onPermissionDenied?: (status: 401 | 403) => void;

  constructor(
    article: ReadingArticle,
    api: ReadingApiClient,
    binding: ReadingProgressBinding,
    onPermissionDenied?: (status: 401 | 403) => void,
    private readonly bookmark?: ReadingBookmarkWriter,
  ) {
    if (!binding)
      throw new Error("Reading tracker requires an account binding");
    this.api = api;
    this.sourceType = article.source_type || "epub";
    this.sourceId = String(article.id || article.source_id || "");
    this.title = article.title || "";
    this.binding = binding;
    this.onPermissionDenied = onPermissionDenied;
    this.handleVisibilityChange = this.handleVisibilityChange.bind(this);
  }

  async start() {
    if (this.binding && !this.binding.isCurrent()) return null;
    this.disposed = false;
    this.isActive = true;
    this.activeStartTime = Date.now();
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    this.resetIdleTimer();
    this.startActivityTimer();
    if (!this.bookmark) await this.retryPendingProgress();
    if (this.binding && !this.binding.isCurrent()) return null;
    trackEvent({
      event_name: "reading_content_start",
      module: "reading",
      action: "start",
      source_type: this.sourceType,
      content_id: this.sourceId,
      attributes: {
        article_title: this.title,
      },
    });
    return null;
  }

  setProgressSuppressed(suppressed: boolean) {
    if (this.disposed || (this.binding && !this.binding.isCurrent())) return;
    this.progressSuppressed = suppressed;
  }

  getCurrentSourceId(): string {
    return this.sourceId;
  }

  setContentSource(
    sourceId: string,
    sourceType = this.sourceType,
    title = this.title,
  ) {
    if (this.disposed || (this.binding && !this.binding.isCurrent())) return;
    const nextSourceId = sourceId.trim();
    if (!nextSourceId || nextSourceId === this.sourceId) {
      return;
    }

    void this.flushProgress();
    void this.flushActivity();
    this.sourceId = nextSourceId;
    this.sourceType = sourceType;
    this.title = title;
    this.currentAnchor = null;
    this.progressDirty = false;
  }

  setAnchor(anchor: ContentAnchor, options: { immediate?: boolean } = {}) {
    const normalized = normalizeAnchor(anchor);
    if (
      !normalized ||
      this.disposed ||
      (this.binding && !this.binding.isCurrent())
    ) {
      return;
    }

    this.recordInteraction();
    if (this.progressSuppressed) {
      return;
    }

    this.currentAnchor = normalized;
    this.progressDirty = true;
    if (options.immediate) {
      void this.flushProgress();
      return;
    }
    this.scheduleProgressFlush();
  }

  onSentenceView(idx: number | string) {
    const parsedIdx = typeof idx === "string" ? Number.parseInt(idx, 10) : idx;
    if (!Number.isFinite(parsedIdx)) {
      return;
    }
    this.setAnchor({ kind: "sentence", index: parsedIdx });
  }

  onPageView(idx: number | string) {
    const parsedIdx = typeof idx === "string" ? Number.parseInt(idx, 10) : idx;
    if (!Number.isFinite(parsedIdx)) {
      return;
    }
    this.setAnchor({ kind: "page", index: parsedIdx });
  }

  recordInteraction() {
    if (this.disposed || (this.binding && !this.binding.isCurrent())) return;
    this.recordActiveTime();
    this.resetIdleTimer();
  }

  onInteraction() {
    this.recordInteraction();
  }

  onWordClick() {
    if (this.disposed || (this.binding && !this.binding.isCurrent())) return;
    this.wordClickCount += 1;
    this.recordInteraction();
    trackEvent({
      event_name: "reading_word_click",
      module: "reading",
      action: "click",
      source_type: this.sourceType,
      content_id: this.sourceId,
    });
  }

  async flushProgress() {
    if (!this.currentAnchor || !this.progressDirty || this.progressSuppressed) {
      return this.progressWriteChain;
    }

    if (this.progressTimer) {
      clearTimeout(this.progressTimer);
      this.progressTimer = null;
    }

    const request: ContentProgressRequest = {
      source_type: this.sourceType,
      source_id: this.sourceId,
      anchor: this.currentAnchor,
    };
    this.progressDirty = false;

    if (this.bookmark) {
      const saved = this.bookmark.save({
        ...request,
        document_revision: this.bookmark.documentRevision,
      });
      return this.enqueueProgressWrite(() => saved);
    }
    const storage = getStorage();
    if (!storage) {
      this.progressDirty = true;
      return;
    }
    // Persist now, not after an older HTTP request; exact receipts protect a
    // newer cursor from late acknowledgements and rapid account switches.
    const saved = writeReadingProgressOutbox(storage, this.binding, request);
    void saved.catch(() => undefined);
    return this.enqueueProgressWrite(async () => {
      let receipt: ReadingProgressSnapshot;
      try {
        receipt = await saved;
      } catch (error) {
        if (this.currentAnchor === request.anchor) this.progressDirty = true;
        reportWebActionFailure(error, {
          operation: "reading.progress.pending_write",
          severity: "warning",
        });
        return;
      }
      await this.sendPendingReceipt(storage, receipt);
    });
  }

  async flushActivity() {
    if (this.binding && !this.binding.isCurrent()) return;
    this.recordActiveTime();
    const basis = {
      source_type: this.sourceType,
      source_id: this.sourceId,
      mode: "reading" as const,
      ...(this.currentAnchor ? { anchor: this.currentAnchor } : {}),
      ...(this.bookmark
        ? {
            update_resume: false,
            document_revision: this.bookmark.documentRevision,
            ...(!this.bookmark.documentRevision ? { anchor: null } : {}),
          }
        : {}),
    };

    try {
      await this.activityBuffer.flush(
        basis,
        (request) =>
          runWithRequestDeadline(
            (signal) =>
              this.api.post(
                "/api/content/activity",
                request as unknown as Record<string, unknown>,
                { signal },
              ),
            15_000,
          ),
        () => this.binding.isCurrent(),
      );
    } catch (error) {
      if (this.binding && !this.binding.isCurrent()) return;
      this.reportPermissionDenied(error);
      reportWebActionFailure(error, {
        operation: "reading.activity.flush",
        severity: "warning",
      });
    }
  }

  async dispose() {
    if (this.disposed) return this.progressWriteChain;
    this.disposed = true;
    if (this.progressTimer) {
      clearTimeout(this.progressTimer);
      this.progressTimer = null;
    }
    if (this.activityTimer) {
      clearInterval(this.activityTimer);
      this.activityTimer = null;
    }
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    document.removeEventListener(
      "visibilitychange",
      this.handleVisibilityChange,
    );
    this.recordActiveTime();
    this.isActive = false;
    await this.flushProgress();
    await this.progressWriteChain;
    await this.flushActivity();
    if (this.binding && !this.binding.isCurrent()) return;
    trackEvent({
      event_name: "reading_content_end",
      module: "reading",
      action: "end",
      source_type: this.sourceType,
      content_id: this.sourceId,
      duration_ms: this.totalActiveMs,
      attributes: {
        word_click_count: this.wordClickCount,
      },
    });
  }

  async end() {
    await this.dispose();
    return null;
  }

  getStats() {
    return {
      currentAnchor: this.currentAnchor,
      totalActiveSeconds: Math.round(this.totalActiveMs / 1000),
      pendingActivitySeconds: Math.floor(
        this.activityBuffer.pendingMilliseconds / 1000,
      ),
      wordClickCount: this.wordClickCount,
    };
  }

  private handleVisibilityChange() {
    if (this.disposed || (this.binding && !this.binding.isCurrent())) return;
    if (document.hidden) {
      this.recordActiveTime();
      this.isActive = false;
      if (this.idleTimer) {
        clearTimeout(this.idleTimer);
        this.idleTimer = null;
      }
      void this.flushProgress();
      void this.flushActivity();
      return;
    }

    this.isActive = true;
    this.activeStartTime = Date.now();
    this.resetIdleTimer();
  }

  private recordActiveTime() {
    if (!this.isActive) {
      return;
    }

    const now = Date.now();
    const end = Math.min(now, this.activeUntil);
    const elapsed = Math.max(0, end - this.activeStartTime);
    if (elapsed > 0) {
      this.totalActiveMs += elapsed;
      this.activityBuffer.record(this.activeStartTime, end);
    }
    this.activeStartTime = now;
  }

  private resetIdleTimer() {
    if (!this.isActive) {
      this.isActive = true;
      this.activeStartTime = Date.now();
    }

    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
    }

    this.activeUntil = Date.now() + IDLE_THRESHOLD_MS;
    this.idleTimer = setTimeout(() => {
      this.recordActiveTime();
      this.isActive = false;
    }, IDLE_THRESHOLD_MS);
  }

  private startActivityTimer() {
    if (this.activityTimer) {
      clearInterval(this.activityTimer);
    }
    this.activityTimer = setInterval(() => {
      void this.flushActivity();
    }, ACTIVITY_FLUSH_INTERVAL_MS);
  }

  private scheduleProgressFlush() {
    if (this.progressTimer) {
      clearTimeout(this.progressTimer);
    }
    this.progressTimer = setTimeout(() => {
      void this.flushProgress();
    }, PROGRESS_DEBOUNCE_MS);
  }

  private async retryPendingProgress() {
    const storage = getStorage();
    if (!storage) {
      return;
    }

    const binding = this.binding,
      sourceType = this.sourceType,
      sourceId = this.sourceId;
    return this.enqueueProgressWrite(async () => {
      try {
        const receipt = await readReadingProgressOutbox(
          storage,
          binding,
          sourceType,
          sourceId,
        );
        if (receipt) await this.sendPendingReceipt(storage, receipt);
      } catch (error) {
        reportWebActionFailure(error, {
          operation: "reading.progress.pending_read",
          severity: "warning",
        });
      }
    });
  }

  private enqueueProgressWrite(operation: () => Promise<void>) {
    const queued = this.progressWriteChain
      .catch(() => undefined)
      .then(operation);
    this.progressWriteChain = queued.then(
      () => undefined,
      () => undefined,
    );
    return queued;
  }

  private reportPermissionDenied(error: unknown) {
    const status = getErrorStatus(error);
    if (this.binding?.isCurrent() && (status === 401 || status === 403))
      this.onPermissionDenied?.(status);
  }

  private async sendPendingReceipt(
    storage: StorageAdapter,
    receipt: ReadingProgressSnapshot,
  ) {
    // A durable conditional-replay basis must never escape through the normal
    // tracker PUT retry path. The restoration coordinator owns that receipt.
    if (!this.binding?.isCurrent() || receipt.replayBasis) return;
    const request = receipt.request;
    try {
      const latest = await readReadingProgressOutbox(
        storage,
        this.binding,
        request.source_type,
        request.source_id,
      );
      if (!this.binding.isCurrent() || latest?.raw !== receipt.raw) return;
      const response = await runWithRequestDeadline(
        (signal) =>
          this.api.put(
            "/api/content/progress",
            request as unknown as Record<string, unknown>,
            { signal },
          ) as Promise<ContentProgressResponse>,
        15_000,
      );
      if (!this.binding.isCurrent()) return;
      if (
        response?.source_id !== request.source_id ||
        response.source_type !== request.source_type
      )
        throw new Error("Progress acknowledgement identity changed");
      notifyContentProgressChanged({
        sourceType: request.source_type as ContentProgressSourceType,
        sourceId: response?.source_id || request.source_id,
        status: response?.is_completed ? "finished" : "progress",
        origin: "web",
      });
      await acknowledgeReadingProgressOutbox(storage, receipt);
    } catch (error) {
      this.reportPermissionDenied(error);
      // Unacknowledged business progress survives all rejected writes.
    }
  }
}
