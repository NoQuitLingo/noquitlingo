/**
 * useReadingTracker - Cross-platform anchor progress and activity tracking.
 *
 * IMPORTANT: You must call setPlatformAdapter() before using this hook.
 */

import { useCallback, useEffect, useRef } from "react";
import {
  contentProgressApi,
  type ContentActivityRequest,
  type ContentAnchor,
  type ContentProgressRequest,
} from "@lumoralingo/api";
import { getPlatformAdapter } from "../platform/adapter";
import { readAccountRegistry } from "../utils/accountRegistry";
import { notifyContentProgressChanged } from "../utils/contentProgressEvents";

const IDLE_THRESHOLD_MS = 30000;
const PROGRESS_DEBOUNCE_MS = 1000;
const ACTIVITY_FLUSH_INTERVAL_MS = 30000;
const PENDING_PROGRESS_KEY_PREFIX = "lumoralingo:content-progress-pending:v1";

export interface UseReadingTrackerProps {
  articleId: string;
  articleTitle: string;
  sentences: string[];
  sourceType?: string;
  initialProgressSuppressed?: boolean;
}

export interface ReadingTrackerState {
  isActive: boolean;
  activeStartTime: number;
  totalActiveMs: number;
  pendingActivityMs: number;
  currentAnchor: ContentAnchor | null;
  progressDirty: boolean;
  progressSuppressed: boolean;
  wordClickCount: number;
}

type PendingContentProgress = ContentProgressRequest & {
  saved_at: string;
  attempt_count: number;
};

interface PendingReadingArticle {
  id?: string;
  source_id?: string;
  source_type?: string;
}

function getLocalDateString(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function createInitialTrackerState(
  progressSuppressed = false,
): ReadingTrackerState {
  return {
    isActive: true,
    activeStartTime: Date.now(),
    totalActiveMs: 0,
    pendingActivityMs: 0,
    currentAnchor: null,
    progressDirty: false,
    progressSuppressed,
    wordClickCount: 0,
  };
}

function encodeKeyPart(value: string): string {
  return encodeURIComponent(value || "-");
}

function normalizeAnchor(anchor: ContentAnchor): ContentAnchor | null {
  if (!Number.isFinite(anchor.index)) {
    return null;
  }
  return {
    kind: anchor.kind,
    index: Math.max(0, Math.floor(anchor.index)),
  };
}

function getErrorStatus(error: unknown): number | null {
  const status = (error as { status?: unknown })?.status;
  if (typeof status === "number") {
    return status;
  }

  const responseStatus = (error as { response?: { status?: unknown } })?.response
    ?.status;
  return typeof responseStatus === "number" ? responseStatus : null;
}

async function getPendingProgressKeyForSource(
  sourceType: string,
  sourceId: string,
): Promise<string> {
  const storage = getPlatformAdapter()?.storage;
  let accountId = "anonymous";
  let backendOrigin = "default";

  if (storage) {
    try {
      const registry = await readAccountRegistry(storage);
      accountId = registry.activeAccountId || accountId;
      backendOrigin =
        registry.accounts.find((account) => account.id === registry.activeAccountId)
          ?.backendBaseUrl || backendOrigin;
    } catch {
      accountId = "anonymous";
      backendOrigin = "default";
    }
  }

  return [
    PENDING_PROGRESS_KEY_PREFIX,
    encodeKeyPart(accountId),
    encodeKeyPart(backendOrigin),
    encodeKeyPart(sourceType),
    encodeKeyPart(sourceId),
  ].join(":");
}

export async function getPendingReadingProgress(
  article: PendingReadingArticle,
): Promise<ContentAnchor | null> {
  const storage = getPlatformAdapter()?.storage;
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
        (await storage.getItem(
          await getPendingProgressKeyForSource(sourceType, sourceId),
        )) || "null",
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

export function useReadingTracker({
  articleId,
  articleTitle: _articleTitle,
  sentences: _sentences,
  sourceType = "epub",
  initialProgressSuppressed = false,
}: UseReadingTrackerProps) {
  const sourceIdRef = useRef(articleId);
  const sourceTypeRef = useRef(sourceType);
  const activeArticleIdRef = useRef(articleId);
  const suppressionSeededArticleIdRef = useRef(
    initialProgressSuppressed ? articleId : "",
  );
  const stateRef = useRef<ReadingTrackerState>(
    createInitialTrackerState(initialProgressSuppressed),
  );

  if (activeArticleIdRef.current !== articleId) {
    activeArticleIdRef.current = articleId;
    sourceIdRef.current = articleId;
    sourceTypeRef.current = sourceType;
    stateRef.current = createInitialTrackerState(initialProgressSuppressed);
    suppressionSeededArticleIdRef.current = initialProgressSuppressed
      ? articleId
      : "";
  } else if (
    initialProgressSuppressed &&
    suppressionSeededArticleIdRef.current !== articleId
  ) {
    stateRef.current.progressSuppressed = true;
    suppressionSeededArticleIdRef.current = articleId;
  }

  const timerRef = useRef<{
    idle: ReturnType<typeof setTimeout> | null;
    progress: ReturnType<typeof setTimeout> | null;
    activity: ReturnType<typeof setInterval> | null;
  }>({
    idle: null,
    progress: null,
    activity: null,
  });

  useEffect(() => {
    sourceIdRef.current = articleId;
    sourceTypeRef.current = sourceType;
  }, [articleId, sourceType]);

  const recordActiveTime = useCallback(() => {
    if (!stateRef.current.isActive) {
      return;
    }

    const now = Date.now();
    const elapsed = Math.max(0, now - stateRef.current.activeStartTime);
    if (elapsed > 0) {
      stateRef.current.totalActiveMs += elapsed;
      stateRef.current.pendingActivityMs += elapsed;
    }
    stateRef.current.activeStartTime = now;
  }, []);

  const resetIdleTimer = useCallback(() => {
    if (!stateRef.current.isActive) {
      stateRef.current.isActive = true;
      stateRef.current.activeStartTime = Date.now();
    }

    if (timerRef.current.idle) {
      clearTimeout(timerRef.current.idle);
    }

    timerRef.current.idle = setTimeout(() => {
      recordActiveTime();
      stateRef.current.isActive = false;
    }, IDLE_THRESHOLD_MS);
  }, [recordActiveTime]);

  const getPendingProgressKey = useCallback(async () => {
    return getPendingProgressKeyForSource(
      sourceTypeRef.current,
      sourceIdRef.current,
    );
  }, []);

  const storePendingProgress = useCallback(
    async (request: ContentProgressRequest) => {
      const storage = getPlatformAdapter()?.storage;
      if (!storage) {
        return;
      }

      const pendingKey = await getPendingProgressKey();
      let previousAttempts = 0;
      try {
        const previous = JSON.parse(
          (await storage.getItem(pendingKey)) || "null",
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
      await storage.setItem(pendingKey, JSON.stringify(pending));
    },
    [getPendingProgressKey],
  );

  const retryPendingProgress = useCallback(async () => {
    const storage = getPlatformAdapter()?.storage;
    if (!storage || !sourceIdRef.current) {
      return;
    }

    const pendingKey = await getPendingProgressKey();
    let pending: PendingContentProgress | null = null;
    try {
      pending = JSON.parse(
        (await storage.getItem(pendingKey)) || "null",
      ) as PendingContentProgress | null;
    } catch {
      pending = null;
    }

    if (
      !pending ||
      pending.source_type !== sourceTypeRef.current ||
      pending.source_id !== sourceIdRef.current ||
      !normalizeAnchor(pending.anchor)
    ) {
      return;
    }

    const request: ContentProgressRequest = {
      source_type: pending.source_type,
      source_id: pending.source_id,
      anchor: normalizeAnchor(pending.anchor)!,
    };

    try {
      const response = await contentProgressApi.putProgress(request);
      if (response?.source_id && sourceIdRef.current === request.source_id) {
        sourceIdRef.current = response.source_id;
      }
      notifyContentProgressChanged({
        sourceType: sourceTypeRef.current as "epub" | "comic",
        sourceId: response?.source_id || request.source_id,
        status: response?.is_completed ? "finished" : "progress",
        origin: "mobile",
      });
      await storage.removeItem(pendingKey);
    } catch (error) {
      const status = getErrorStatus(error);
      if (status !== null && status >= 400 && status < 500) {
        await storage.removeItem(pendingKey);
      }
    }
  }, [getPendingProgressKey]);

  const flushProgress = useCallback(async () => {
    const anchor = stateRef.current.currentAnchor;
    if (
      !anchor ||
      !stateRef.current.progressDirty ||
      stateRef.current.progressSuppressed ||
      !sourceIdRef.current
    ) {
      return;
    }

    if (timerRef.current.progress) {
      clearTimeout(timerRef.current.progress);
      timerRef.current.progress = null;
    }

    const request: ContentProgressRequest = {
      source_type: sourceTypeRef.current,
      source_id: sourceIdRef.current,
      anchor,
    };
    stateRef.current.progressDirty = false;
    const pendingKey = await getPendingProgressKey();

    try {
      const response = await contentProgressApi.putProgress(request);
      if (response?.source_id && sourceIdRef.current === request.source_id) {
        sourceIdRef.current = response.source_id;
      }
      notifyContentProgressChanged({
        sourceType: sourceTypeRef.current as "epub" | "comic",
        sourceId: response?.source_id || request.source_id,
        status: response?.is_completed ? "finished" : "progress",
        origin: "mobile",
      });
      const storage = getPlatformAdapter()?.storage;
      if (storage) {
        await storage.removeItem(pendingKey);
      }
    } catch (error) {
      const status = getErrorStatus(error);
      const storage = getPlatformAdapter()?.storage;
      if (status !== null && status >= 400 && status < 500) {
        if (storage) {
          await storage.removeItem(pendingKey);
        }
        return;
      }
      await storePendingProgress(request);
    }
  }, [getPendingProgressKey, storePendingProgress]);

  const scheduleProgressFlush = useCallback(() => {
    if (timerRef.current.progress) {
      clearTimeout(timerRef.current.progress);
    }
    timerRef.current.progress = setTimeout(() => {
      void flushProgress();
    }, PROGRESS_DEBOUNCE_MS);
  }, [flushProgress]);

  const flushActivity = useCallback(async () => {
    if (!sourceIdRef.current) {
      return;
    }

    recordActiveTime();
    const seconds = Math.floor(stateRef.current.pendingActivityMs / 1000);
    if (seconds <= 0) {
      return;
    }

    const request: ContentActivityRequest = {
      source_type: sourceTypeRef.current,
      source_id: sourceIdRef.current,
      mode: "reading",
      local_date: getLocalDateString(),
      active_seconds_delta: seconds,
      ...(stateRef.current.currentAnchor
        ? { anchor: stateRef.current.currentAnchor }
        : {}),
    };

    try {
      await contentProgressApi.postActivity(request);
    } catch (error) {
      console.error("[ReadingTracker] Activity flush failed", error);
    } finally {
      stateRef.current.pendingActivityMs = Math.max(
        0,
        stateRef.current.pendingActivityMs - seconds * 1000,
      );
    }
  }, [recordActiveTime]);

  const onInteraction = useCallback(() => {
    recordActiveTime();
    resetIdleTimer();
  }, [recordActiveTime, resetIdleTimer]);

  const setAnchor = useCallback(
    (anchor: ContentAnchor, options: { immediate?: boolean } = {}) => {
      const normalized = normalizeAnchor(anchor);
      if (!normalized || !sourceIdRef.current) {
        return;
      }

      onInteraction();

      if (stateRef.current.progressSuppressed) {
        return;
      }

      stateRef.current.currentAnchor = normalized;
      stateRef.current.progressDirty = true;

      if (options.immediate) {
        void flushProgress();
        return;
      }
      scheduleProgressFlush();
    },
    [flushProgress, onInteraction, scheduleProgressFlush],
  );

  const setProgressSuppressed = useCallback((suppressed: boolean) => {
    stateRef.current.progressSuppressed = suppressed;
    if (!suppressed) {
      void flushProgress();
    }
  }, [flushProgress]);

  const setContentSource = useCallback(
    (sourceId: string, sourceType = sourceTypeRef.current) => {
      const nextSourceId = sourceId.trim();
      if (!nextSourceId || nextSourceId === sourceIdRef.current) {
        return;
      }

      void flushProgress();
      void flushActivity();
      sourceIdRef.current = nextSourceId;
      sourceTypeRef.current = sourceType;
      stateRef.current.currentAnchor = null;
      stateRef.current.progressDirty = false;
    },
    [flushActivity, flushProgress],
  );

  const onSentenceView = useCallback(
    (index: number | string) => {
      const parsed = typeof index === "string" ? Number.parseInt(index, 10) : index;
      if (!Number.isFinite(parsed)) {
        return;
      }
      setAnchor({ kind: "sentence", index: parsed });
    },
    [setAnchor],
  );

  const onPageView = useCallback(
    (index: number | string) => {
      const parsed = typeof index === "string" ? Number.parseInt(index, 10) : index;
      if (!Number.isFinite(parsed)) {
        return;
      }
      setAnchor({ kind: "page", index: parsed });
    },
    [setAnchor],
  );

  const onWordClick = useCallback(() => {
    stateRef.current.wordClickCount += 1;
    onInteraction();
  }, [onInteraction]);

  useEffect(() => {
    if (!articleId) {
      return undefined;
    }

    stateRef.current = createInitialTrackerState(initialProgressSuppressed);
    resetIdleTimer();
    void retryPendingProgress();
    timerRef.current.activity = setInterval(() => {
      void flushActivity();
    }, ACTIVITY_FLUSH_INTERVAL_MS);

    const cleanupVisibility = getPlatformAdapter()?.visibility?.onVisibilityChange(
      (isVisible) => {
        if (isVisible) {
          stateRef.current.isActive = true;
          stateRef.current.activeStartTime = Date.now();
          resetIdleTimer();
          return;
        }

        recordActiveTime();
        stateRef.current.isActive = false;
        if (timerRef.current.idle) {
          clearTimeout(timerRef.current.idle);
          timerRef.current.idle = null;
        }
        void flushProgress();
        void flushActivity();
      },
    );

    return () => {
      cleanupVisibility?.();
      if (timerRef.current.idle) {
        clearTimeout(timerRef.current.idle);
        timerRef.current.idle = null;
      }
      if (timerRef.current.progress) {
        clearTimeout(timerRef.current.progress);
        timerRef.current.progress = null;
      }
      if (timerRef.current.activity) {
        clearInterval(timerRef.current.activity);
        timerRef.current.activity = null;
      }
      recordActiveTime();
      void flushProgress();
      void flushActivity();
    };
  }, [
    articleId,
    flushActivity,
    flushProgress,
    initialProgressSuppressed,
    recordActiveTime,
    resetIdleTimer,
    retryPendingProgress,
  ]);

  return {
    setContentSource,
    onSentenceView,
    onPageView,
    onWordClick,
    onInteraction,
    flushProgress,
    flushActivity,
    setProgressSuppressed,
  };
}
