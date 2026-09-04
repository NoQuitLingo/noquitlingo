import type {
  ContentActivityRequest,
  ContentAnchor,
  ContentProgressRequest,
  ContentProgressResponse,
} from "@lumoralingo/api";
import { notifyContentProgressChanged } from "@lumoralingo/shared";

import {
  getActiveAccountBackendOrigin,
  readAccountRegistry,
} from "../auth/accountProfiles";
import { reportWebActionFailure } from "./actionFailureReporting";
import { trackEvent } from "./analyticsTracker";

const IDLE_THRESHOLD_MS = 30000;
const PROGRESS_DEBOUNCE_MS = 1000;
const ACTIVITY_FLUSH_INTERVAL_MS = 30000;
const PENDING_PROGRESS_KEY_PREFIX = "lumoralingo:content-progress-pending:v1";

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
  post: (path: string, payload: Record<string, unknown>) => Promise<unknown>;
  put: (path: string, payload: Record<string, unknown>) => Promise<unknown>;
}

interface PendingContentProgress {
  source_type: string;
  source_id: string;
  anchor: ContentAnchor;
  saved_at: string;
  attempt_count: number;
}

function getStorage(): Pick<
  Storage,
  "getItem" | "setItem" | "removeItem"
> | null {
  if (typeof window !== "undefined" && window.localStorage) {
    return window.localStorage;
  }
  if (typeof globalThis.localStorage !== "undefined") {
    return globalThis.localStorage;
  }
  return null;
}

function encodeKeyPart(value: string): string {
  return encodeURIComponent(value || "-");
}

function getLocalDateString(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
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

function getPendingProgressKeyForSource(
  sourceType: string,
  sourceId: string,
): string {
  const registry = readAccountRegistry();
  const accountId = registry.activeAccountId || "anonymous";
  const backendOrigin = getActiveAccountBackendOrigin() || "default";
  return [
    PENDING_PROGRESS_KEY_PREFIX,
    encodeKeyPart(accountId),
    encodeKeyPart(backendOrigin),
    encodeKeyPart(sourceType),
    encodeKeyPart(sourceId),
  ].join(":");
}

export function getPendingReadingProgress(
  article: ReadingArticle,
): ContentAnchor | null {
  const storage = getStorage();
  const sourceType = article.source_type || "epub";
  const sourceIds = Array.from(
    new Set(
      [article.id, article.source_id]
        .map((value) => String(value || "").trim())
        .filter(Boolean),
    ),
  );
  if (!storage || sourceIds.length === 0) {
    return null;
  }

  for (const sourceId of sourceIds) {
    try {
      const pending = JSON.parse(
        storage.getItem(getPendingProgressKeyForSource(sourceType, sourceId)) ||
          "null",
      ) as PendingContentProgress | null;
      if (
        !pending ||
        pending.source_type !== sourceType ||
        pending.source_id !== sourceId
      ) {
        continue;
      }
      const anchor = normalizeAnchor(pending.anchor);
      if (anchor) {
        return anchor;
      }
    } catch {
      continue;
    }
  }
  return null;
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
  private pendingActivityMs = 0;
  private isActive = true;
  private disposed = false;
  private progressSuppressed = false;
  private wordClickCount = 0;

  constructor(article: ReadingArticle, api: ReadingApiClient) {
    this.api = api;
    this.sourceType = article.source_type || "epub";
    this.sourceId = String(article.id || article.source_id || "");
    this.title = article.title || "";
    this.handleVisibilityChange = this.handleVisibilityChange.bind(this);
  }

  async start() {
    this.disposed = false;
    this.isActive = true;
    this.activeStartTime = Date.now();
    document.addEventListener("visibilitychange", this.handleVisibilityChange);
    this.resetIdleTimer();
    this.startActivityTimer();
    await this.retryPendingProgress();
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
    this.progressSuppressed = suppressed;
  }

  setContentSource(
    sourceId: string,
    sourceType = this.sourceType,
    title = this.title,
  ) {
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
    if (!normalized || this.disposed) {
      return;
    }

    this.currentAnchor = normalized;
    this.recordInteraction();
    if (this.progressSuppressed) {
      return;
    }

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
    this.recordActiveTime();
    this.resetIdleTimer();
  }

  onInteraction() {
    this.recordInteraction();
  }

  onWordClick() {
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
      return;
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
    const pendingKey = this.getPendingProgressKey();
    this.progressDirty = false;

    try {
      const response = (await this.api.put(
        "/api/content/progress",
        request as unknown as Record<string, unknown>,
      )) as ContentProgressResponse;
      getStorage()?.removeItem(pendingKey);
      if (
        response?.source_id &&
        this.sourceId === request.source_id &&
        response.source_id !== this.sourceId
      ) {
        this.sourceId = response.source_id;
      }
      notifyContentProgressChanged({
        sourceType: "epub",
        sourceId: response?.source_id || request.source_id,
        status: response?.is_completed ? "finished" : "progress",
        origin: "web",
      });
    } catch (error) {
      const status = getErrorStatus(error);
      if (status !== null && status >= 400 && status < 500) {
        getStorage()?.removeItem(pendingKey);
        return;
      }
      this.storePendingProgress(pendingKey, request);
    }
  }

  async flushActivity() {
    this.recordActiveTime();
    const seconds = Math.floor(this.pendingActivityMs / 1000);
    if (seconds <= 0) {
      return;
    }

    const request: ContentActivityRequest = {
      source_type: this.sourceType,
      source_id: this.sourceId,
      mode: "reading",
      local_date: getLocalDateString(),
      active_seconds_delta: seconds,
      ...(this.currentAnchor ? { anchor: this.currentAnchor } : {}),
    };

    try {
      await this.api.post(
        "/api/content/activity",
        request as unknown as Record<string, unknown>,
      );
      this.pendingActivityMs = Math.max(
        0,
        this.pendingActivityMs - seconds * 1000,
      );
    } catch (error) {
      reportWebActionFailure(error, {
        operation: "reading.activity.flush",
        severity: "warning",
      });
    }
  }

  async dispose() {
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
    await this.flushProgress();
    await this.flushActivity();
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
      pendingActivitySeconds: Math.floor(this.pendingActivityMs / 1000),
      wordClickCount: this.wordClickCount,
    };
  }

  private handleVisibilityChange() {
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
    const elapsed = Math.max(0, now - this.activeStartTime);
    if (elapsed > 0) {
      this.totalActiveMs += elapsed;
      this.pendingActivityMs += elapsed;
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

    this.idleTimer = setTimeout(() => {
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

  private getPendingProgressKey(): string {
    return getPendingProgressKeyForSource(this.sourceType, this.sourceId);
  }

  private async retryPendingProgress() {
    const storage = getStorage();
    if (!storage) {
      return;
    }

    const pendingKey = this.getPendingProgressKey();
    let pending: PendingContentProgress | null = null;
    try {
      pending = JSON.parse(
        storage.getItem(pendingKey) || "null",
      ) as PendingContentProgress | null;
    } catch {
      pending = null;
    }

    const anchor = normalizeAnchor(pending?.anchor);
    if (
      !pending ||
      pending.source_type !== this.sourceType ||
      pending.source_id !== this.sourceId ||
      !anchor
    ) {
      return;
    }

    const request: ContentProgressRequest = {
      source_type: pending.source_type,
      source_id: pending.source_id,
      anchor,
    };

    try {
      const response = (await this.api.put(
        "/api/content/progress",
        request as unknown as Record<string, unknown>,
      )) as ContentProgressResponse;
      storage.removeItem(pendingKey);
      if (response?.source_id && response.source_id !== this.sourceId) {
        this.sourceId = response.source_id;
      }
    } catch (error) {
      const status = getErrorStatus(error);
      if (status !== null && status >= 400 && status < 500) {
        storage.removeItem(pendingKey);
      }
    }
  }

  private storePendingProgress(
    pendingKey: string,
    request: ContentProgressRequest,
  ) {
    const storage = getStorage();
    if (!storage) {
      return;
    }

    let previousAttempts = 0;
    try {
      const previous = JSON.parse(
        storage.getItem(pendingKey) || "null",
      ) as PendingContentProgress | null;
      previousAttempts = previous?.attempt_count || 0;
    } catch {
      previousAttempts = 0;
    }

    const pending: PendingContentProgress = {
      ...request,
      saved_at: new Date().toISOString(),
      attempt_count: previousAttempts + 1,
    };
    storage.setItem(pendingKey, JSON.stringify(pending));
  }
}
