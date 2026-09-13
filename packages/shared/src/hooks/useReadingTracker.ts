/**
 * useReadingTracker - Cross-platform anchor progress and activity tracking.
 *
 * IMPORTANT: You must call setPlatformAdapter() before using this hook.
 */

import { useCallback, useEffect, useMemo } from "react";
import {
  contentProgressApi,
  runWithRequestDeadline,
  type ContentActivityRequest,
  type ContentAnchor,
  type ContentProgressRequest,
} from "@lumoralingo/api";
import { getPlatformAdapter, type StorageAdapter } from "../platform/adapter";
import { notifyContentProgressChanged } from "../utils/contentProgressEvents";
import { reportSharedActionFailure } from "../utils/actionFailureFeedback";
import type { ReadingProgressBinding } from "../utils/readingProgressBinding";
import type { ReadingBookmarkWriter } from "../utils/readingBookmarkController";
import {
  acknowledgeReadingProgressOutbox,
  readReadingProgressOutbox,
  writeReadingProgressOutbox,
  type ReadingProgressSnapshot,
} from "../utils/readingProgressOutbox";

const IDLE_THRESHOLD_MS = 30000;
const PROGRESS_DEBOUNCE_MS = 1000;
const ACTIVITY_FLUSH_INTERVAL_MS = 30000;

export interface UseReadingTrackerProps {
  articleId: string;
  articleTitle: string;
  sentences: string[];
  sourceType?: string;
  initialProgressSuppressed?: boolean;
  enabled?: boolean;
  binding: ReadingProgressBinding | undefined;
  ownerKey?: string;
  progress?: ReadingBookmarkWriter;
  onPermissionDenied?: (status: 401 | 403) => void;
}

export interface ReadingAnchorReportOptions {
  immediate?: boolean;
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

function getLocalDateString(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, "0");
  const day = String(date.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function createInitialTrackerState(
  progressSuppressed = false,
  enabled = true,
): ReadingTrackerState {
  return {
    isActive: enabled,
    activeStartTime: Date.now(),
    totalActiveMs: 0,
    pendingActivityMs: 0,
    currentAnchor: null,
    progressDirty: false,
    progressSuppressed,
    wordClickCount: 0,
  };
}

function createTrackerOwner(articleId: string, sourceType: string) {
  const ref = <T>(current: T) => ({ current });
  return {
    sourceIdRef: ref(articleId),
    sourceTypeRef: ref(sourceType),
    activeArticleIdRef: ref(articleId),
    suppressionSeededArticleIdRef: ref(""),
    trackingEnabledRef: ref(false),
    stateRef: ref(createInitialTrackerState(false, false)),
    progressWriteChainRef: ref<Promise<void>>(Promise.resolve()),
    timerRef: ref<{
      idle: ReturnType<typeof setTimeout> | null;
      progress: ReturnType<typeof setTimeout> | null;
      activity: ReturnType<typeof setInterval> | null;
    }>({ idle: null, progress: null, activity: null }),
  };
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

  const responseStatus = (error as { response?: { status?: unknown } })
    ?.response?.status;
  return typeof responseStatus === "number" ? responseStatus : null;
}

export function useReadingTracker({
  articleId,
  articleTitle: _articleTitle,
  sentences: _sentences,
  sourceType = "epub",
  initialProgressSuppressed = false,
  enabled = true,
  binding,
  ownerKey,
  progress,
  onPermissionDenied,
}: UseReadingTrackerProps) {
  if (enabled && !binding)
    throw new Error("Reading tracking requires an explicit account binding");
  // Old callbacks and cleanup retain their own mutable state after an account
  // or route change; they cannot read the next owner's source/anchor refs.
  const owner = useMemo(
    () => ({
      ...createTrackerOwner(articleId, sourceType),
      binding,
      progressClaimed: { current: !progress },
    }),
    [articleId, sourceType, binding, ownerKey, progress],
  );
  const {
    sourceIdRef,
    sourceTypeRef,
    activeArticleIdRef,
    suppressionSeededArticleIdRef,
    trackingEnabledRef,
    stateRef,
    progressWriteChainRef,
    timerRef,
  } = owner;
  trackingEnabledRef.current = enabled;
  const reportPermissionDenied = useCallback(
    (error: unknown) => {
      const status = getErrorStatus(error);
      if (binding?.isCurrent() && (status === 401 || status === 403))
        onPermissionDenied?.(status);
    },
    [binding, onPermissionDenied],
  );

  if (activeArticleIdRef.current !== articleId) {
    activeArticleIdRef.current = articleId;
    sourceIdRef.current = articleId;
    sourceTypeRef.current = sourceType;
    stateRef.current = createInitialTrackerState(
      initialProgressSuppressed,
      enabled,
    );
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

  useEffect(() => {
    sourceIdRef.current = articleId;
    sourceTypeRef.current = sourceType;
  }, [articleId, sourceType, owner]);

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
  }, [owner]);

  const resetIdleTimer = useCallback(() => {
    if (!trackingEnabledRef.current) {
      return;
    }
    if (!stateRef.current.isActive) {
      stateRef.current.isActive = true;
      stateRef.current.activeStartTime = Date.now();
    }

    if (timerRef.current.idle) {
      clearTimeout(timerRef.current.idle);
    }

    timerRef.current.idle = setTimeout(() => {
      stateRef.current.isActive = false;
    }, IDLE_THRESHOLD_MS);
  }, [owner, recordActiveTime]);

  const enqueueProgressWrite = useCallback(
    (operation: () => Promise<void>): Promise<void> => {
      const queued = progressWriteChainRef.current
        .catch(() => undefined)
        .then(operation);
      // Attach a rejection handler synchronously so fire-and-forget callers do
      // not create unhandled rejections. Return the original operation promise
      // so explicit callers can still await that operation's settled result.
      progressWriteChainRef.current = queued.then(
        () => undefined,
        () => undefined,
      );
      return queued;
    },
    [owner],
  );

  const sendBoundReceipt = useCallback(
    async (
      storage: StorageAdapter,
      receipt: ReadingProgressSnapshot,
    ): Promise<void> => {
      // A frozen receipt belongs exclusively to conditional restoration, not to
      // an ordinary tracker startup retry. Never silently refresh its basis.
      if (!binding?.isCurrent() || receipt.replayBasis) return;
      try {
        const latest = await readReadingProgressOutbox(
          storage,
          binding,
          receipt.request.source_type,
          receipt.request.source_id,
        );
        if (!binding.isCurrent() || latest?.raw !== receipt.raw) return;
        const response = await runWithRequestDeadline(
          (signal) =>
            contentProgressApi.putProgress(receipt.request, { signal }),
          15_000,
        );
        if (!binding.isCurrent()) return;
        if (
          !response ||
          response.source_type !== receipt.request.source_type ||
          response.source_id !== receipt.request.source_id
        )
          throw new Error("Progress identity changed");
        await acknowledgeReadingProgressOutbox(storage, receipt);
        if (!binding.isCurrent()) return;
        notifyContentProgressChanged({
          sourceType: receipt.request.source_type as
            "epub" | "plain_text" | "comic" | "pdf",
          sourceId: receipt.request.source_id,
          status: response.is_completed ? "finished" : "progress",
          origin: "mobile",
        });
      } catch (error) {
        // Auth, conflicts, storage failures and mismatched ACKs all retain data.
        reportPermissionDenied(error);
      }
    },
    [binding, reportPermissionDenied],
  );

  const retryPendingProgress = useCallback((): Promise<void> => {
    if (progress) return progress.sync();
    const storage = getPlatformAdapter()?.storage;
    const retrySourceType = sourceTypeRef.current;
    const retrySourceId = sourceIdRef.current;
    if (!storage || !retrySourceId || !binding?.isCurrent())
      return Promise.resolve();
    return enqueueProgressWrite(async () => {
      const receipt = await readReadingProgressOutbox(
        storage,
        binding,
        retrySourceType,
        retrySourceId,
      );
      if (receipt) await sendBoundReceipt(storage, receipt);
    });
  }, [binding, enqueueProgressWrite, owner, progress, sendBoundReceipt]);

  const flushProgress = useCallback((): Promise<void> => {
    if (!binding) return progressWriteChainRef.current;
    const anchor = stateRef.current.currentAnchor;
    if (
      !anchor ||
      !stateRef.current.progressDirty ||
      stateRef.current.progressSuppressed ||
      !sourceIdRef.current
    ) {
      return progress && binding.isCurrent()
        ? progressWriteChainRef.current.then(() => progress.sync())
        : progressWriteChainRef.current;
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

    if (progress) {
      const saved = progress.save(request);
      progressWriteChainRef.current = saved.catch(() => undefined);
      return saved;
    }
    const storage = getPlatformAdapter()?.storage;
    if (!storage) {
      stateRef.current.progressDirty = true;
      return Promise.resolve();
    }
    // Enqueue the local write now, not behind a previous HTTP request. Every
    // acknowledgement compares its receipt so late replies cannot delete a
    // newer pending cursor, including a rapid switch away and back.
    const saved = writeReadingProgressOutbox(storage, binding, request);
    void saved.catch(() => undefined);
    return enqueueProgressWrite(async () => {
      let receipt;
      try {
        receipt = await saved;
      } catch (error) {
        if (stateRef.current.currentAnchor === anchor)
          stateRef.current.progressDirty = true;
        reportSharedActionFailure(error, {
          operation: "reading.progress.pending_write",
          severity: "warning",
        });
        return;
      }
      await sendBoundReceipt(storage, receipt);
    });
  }, [binding, enqueueProgressWrite, owner, progress, sendBoundReceipt]);

  const scheduleProgressFlush = useCallback(() => {
    if (timerRef.current.progress) {
      clearTimeout(timerRef.current.progress);
    }
    timerRef.current.progress = setTimeout(() => {
      void flushProgress();
    }, PROGRESS_DEBOUNCE_MS);
  }, [flushProgress, owner]);

  const flushActivity = useCallback(async () => {
    if (!sourceIdRef.current || !binding?.isCurrent()) {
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
      ...(progress
        ? {
            update_resume: false,
            document_revision: progress.documentRevision,
            ...(!progress.documentRevision ? { anchor: null } : {}),
          }
        : {}),
    };

    // Reserve the whole-second delta before awaiting. Focus cleanup and
    // unmount cleanup can run back-to-back during navigation; draining here
    // keeps those concurrent flushes from posting the same activity twice.
    stateRef.current.pendingActivityMs = Math.max(
      0,
      stateRef.current.pendingActivityMs - seconds * 1000,
    );

    try {
      await runWithRequestDeadline(
        (signal) => contentProgressApi.postActivity(request, { signal }),
        15_000,
      );
    } catch (error) {
      if (!binding?.isCurrent()) return;
      reportPermissionDenied(error);
      stateRef.current.pendingActivityMs += seconds * 1000;
      reportSharedActionFailure(error, {
        operation: "reading.activity.flush",
        severity: "warning",
      });
    }
  }, [binding, owner, progress, recordActiveTime, reportPermissionDenied]);

  const onInteraction = useCallback(() => {
    if (!trackingEnabledRef.current || !binding?.isCurrent()) {
      return;
    }
    recordActiveTime();
    resetIdleTimer();
  }, [binding, owner, recordActiveTime, resetIdleTimer]);

  const setAnchor = useCallback(
    (anchor: ContentAnchor, options: ReadingAnchorReportOptions = {}) => {
      if (!trackingEnabledRef.current || !binding?.isCurrent()) {
        return;
      }
      const normalized = normalizeAnchor(anchor);
      if (!normalized || !sourceIdRef.current) {
        return;
      }

      onInteraction();

      if (
        stateRef.current.progressSuppressed ||
        !owner.progressClaimed.current
      ) {
        return;
      }

      stateRef.current.currentAnchor = normalized;
      stateRef.current.progressDirty = true;

      if (progress || options.immediate) {
        void flushProgress();
        return;
      }
      scheduleProgressFlush();
    },
    [
      binding,
      flushProgress,
      onInteraction,
      owner,
      progress,
      scheduleProgressFlush,
    ],
  );

  const setProgressSuppressed = useCallback(
    (suppressed: boolean) => {
      if (!binding?.isCurrent()) return;
      stateRef.current.progressSuppressed = suppressed;
      if (!trackingEnabledRef.current) {
        return;
      }
      if (!suppressed) {
        void flushProgress();
      }
    },
    [binding, flushProgress, owner],
  );

  const setContentSource = useCallback(
    (sourceId: string, sourceType = sourceTypeRef.current) => {
      if (!binding?.isCurrent()) return;
      const nextSourceId = sourceId.trim();
      if (!nextSourceId || nextSourceId === sourceIdRef.current) {
        return;
      }
      if (!trackingEnabledRef.current) {
        sourceIdRef.current = nextSourceId;
        sourceTypeRef.current = sourceType;
        stateRef.current.currentAnchor = null;
        stateRef.current.progressDirty = false;
        return;
      }

      void flushProgress();
      void flushActivity();
      sourceIdRef.current = nextSourceId;
      sourceTypeRef.current = sourceType;
      stateRef.current.currentAnchor = null;
      stateRef.current.progressDirty = false;
    },
    [binding, flushActivity, flushProgress, owner],
  );

  const onSentenceView = useCallback(
    (index: number | string, options?: ReadingAnchorReportOptions) => {
      const parsed =
        typeof index === "string" ? Number.parseInt(index, 10) : index;
      if (!Number.isFinite(parsed)) {
        return;
      }
      setAnchor({ kind: "sentence", index: parsed }, options);
    },
    [setAnchor],
  );

  const onPageView = useCallback(
    (index: number | string, options?: ReadingAnchorReportOptions) => {
      const parsed =
        typeof index === "string" ? Number.parseInt(index, 10) : index;
      if (!Number.isFinite(parsed)) {
        return;
      }
      setAnchor({ kind: "page", index: parsed }, options);
    },
    [setAnchor],
  );

  const onWordClick = useCallback(() => {
    if (!trackingEnabledRef.current || !binding?.isCurrent()) {
      return;
    }
    stateRef.current.wordClickCount += 1;
    onInteraction();
  }, [binding, onInteraction, owner]);

  useEffect(() => {
    if (!articleId || !enabled || !binding?.isCurrent()) {
      stateRef.current = createInitialTrackerState(
        stateRef.current.progressSuppressed,
        false,
      );
      return undefined;
    }

    stateRef.current = createInitialTrackerState(
      stateRef.current.progressSuppressed,
      true,
    );
    resetIdleTimer();
    void retryPendingProgress();
    timerRef.current.activity = setInterval(() => {
      void flushActivity();
    }, ACTIVITY_FLUSH_INTERVAL_MS);

    const cleanupVisibility =
      getPlatformAdapter()?.visibility?.onVisibilityChange((isVisible) => {
        if (!binding?.isCurrent()) return;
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
      });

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
    binding,
    enabled,
    flushActivity,
    flushProgress,
    owner,
    recordActiveTime,
    resetIdleTimer,
    retryPendingProgress,
  ]);

  const claimProgressOwnership = useCallback(() => {
    if (trackingEnabledRef.current && binding?.isCurrent())
      owner.progressClaimed.current = true;
  }, [binding, owner]);

  return {
    claimProgressOwnership,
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
