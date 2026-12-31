import { playMobileHaptic } from "../../lib/mobileHaptics";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import * as DocumentPicker from "expo-document-picker";
import { authService, type ContentUploadKind } from "@noquitlingo/api";
import { MobileContentUploadDestinationSheet } from "./MobileContentUploadDestinationSheet";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { useAuthStore } from "@noquitlingo/store";
import {
  ContentUploadQueue,
  getAvailableContentUploadDestinations,
  useCacheAdmission,
  useContentUploadSelection,
  type SelectedContentUpload,
  type ContentUploadQueueExecutor,
  type ContentUploadQueueItem,
  type ContentUploadQueueSnapshot,
} from "@noquitlingo/shared";

import {
  cancelContentUploadSession,
  createMobileContentUploadSource,
  getMobileContentUploadPickerOptions,
  listActiveContentUploadSessions,
  notifyContentUploadBatchCompleted,
  uploadMobileContentSourceAndWait,
  type MobileContentUploadAsset,
  type MobileContentUploadSource,
} from "../../lib/contentUploads";
import { getMobileClientCache } from "../../lib/mobileClientCache";
import { markMobileUploadShelvesForRefresh } from "../../lib/mobileReadingCatalog";
import { useFeatureEnabled } from "../../hooks/useFeatureEnabled";
import {
  dismissNativeNotice,
  showNativeNotice,
} from "../../components/ui/nativeNotice";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../utils/mobileActionFailure";
import {
  getUploadErrorCode,
  isUnsupportedUploadFormat,
} from "./mobileContentUploadErrors";

export type AddMobileContentUploadAssetsResult = {
  accepted: number;
  rejected: number;
};

interface MobileContentUploadActions {
  addAssets: (
    assets: readonly MobileContentUploadAsset[],
    destination?: ContentUploadKind,
  ) => AddMobileContentUploadAssetsResult;
  chooseFiles: (destination?: ContentUploadKind) => Promise<void>;
  pause: (id: string) => boolean;
  resume: (id: string) => boolean;
  cancel: (id: string) => Promise<boolean>;
  cancelReadingBatch: (id: string) => void;
  reselect: (id: string) => void;
  retry: (id: string) => boolean;
  retryAll: () => number;
  clearSettled: () => void;
}

interface MobileContentUploadContextValue extends MobileContentUploadActions {
  snapshot: ContentUploadQueueSnapshot;
}

const UPLOAD_COMPLETE_DISMISS_MS = 2400;

function isFormatRejection(item: ContentUploadQueueItem): boolean {
  return (
    item.phase === "failed" &&
    !item.retryable &&
    isUnsupportedUploadFormat(getUploadErrorCode(item))
  );
}

interface MobileContentUploadProviderProps {
  children: ReactNode;
  executor?: ContentUploadQueueExecutor<MobileContentUploadSource>;
}

const MobileContentUploadActionsContext =
  createContext<MobileContentUploadActions | null>(null);
const MobileContentUploadSnapshotContext =
  createContext<ContentUploadQueueSnapshot | null>(null);

export function MobileContentUploadProvider({
  children,
  executor = uploadMobileContentSourceAndWait,
}: MobileContentUploadProviderProps) {
  const cache = getMobileClientCache();
  const admission = useCacheAdmission(cache);
  const sessionScope = useAuthStore((state) => state.sessionScope);
  // Signup binds the account before email verification admits learning. The
  // shell stays mounted across both steps, including same-account readmission.
  const scopeKey = admission.scope === sessionScope ? sessionScope : null;
  const comicsEnabled = useFeatureEnabled("comics");
  const { formatter } = useI18n();
  const owner = useMemo(() => {
    const isAdmissionCurrent = authService.captureLocalAdmissionGuard();
    return {
      scopeKey,
      isCurrent: () =>
        Boolean(scopeKey) &&
        cache.getAdmission() === admission &&
        useAuthStore.getState().sessionScope === scopeKey &&
        isAdmissionCurrent(),
    };
  }, [admission, cache, scopeKey]);
  const currentOwnerRef = useRef<typeof owner | null>(null);
  const batchOwnerRef = useRef<typeof owner | null>(null);
  const batchReadyKinds = useRef(new Set<ContentUploadKind>());
  const feedbackOwnerRef = useRef<typeof owner | null>(null);
  const pickerRef = useRef<object | null>(null);
  const pickerPolicy = useMemo(() => ({ comicsEnabled }), [comicsEnabled]);
  const currentPickerPolicy = useRef(pickerPolicy);
  useLayoutEffect(() => {
    currentPickerPolicy.current = pickerPolicy;
  }, [pickerPolicy]);
  const reportedFailuresRef = useRef(new Set<string>());
  const formatRejectionNoticeId = useRef<number | null>(null);
  const isCurrent = useCallback(
    () => currentOwnerRef.current === owner && owner.isCurrent(),
    [owner],
  );
  const [queue] = useState(
    () =>
      new ContentUploadQueue<MobileContentUploadSource>(
        async (source, options) => {
          const runOwner = currentOwnerRef.current;
          const upload = await executor(source, options);
          if (
            upload.status === "ready" &&
            !options.signal?.aborted &&
            currentOwnerRef.current === runOwner &&
            runOwner?.isCurrent()
          ) {
            batchReadyKinds.current.add(upload.content_kind);
          }
          return upload;
        },
        {
          cancelSession: (session, options) =>
            cancelContentUploadSession(session, options),
          onBatchSettled: ({ readyCount, failedCount }) => {
            const completedOwner = batchOwnerRef.current;
            const feedbackOwner = feedbackOwnerRef.current;
            const readyKinds = batchReadyKinds.current;
            batchOwnerRef.current = null;
            batchReadyKinds.current = new Set();
            feedbackOwnerRef.current = null;
            // Restored server work is silent; only a locally initiated batch gets
            // one foreground outcome cue, never one cue per imported file.
            if (feedbackOwner && (failedCount > 0 || readyCount > 0)) {
              playMobileHaptic(
                failedCount > 0 ? "error" : "complete",
                () =>
                  currentOwnerRef.current === feedbackOwner &&
                  feedbackOwner.isCurrent(),
              );
            }
            if (
              readyCount > 0 &&
              completedOwner?.scopeKey &&
              currentOwnerRef.current === completedOwner &&
              completedOwner.isCurrent()
            ) {
              markMobileUploadShelvesForRefresh(
                completedOwner.scopeKey,
                readyKinds,
              );
              notifyContentUploadBatchCompleted(completedOwner.scopeKey);
            }
          },
        },
      ),
  );
  const queueSnapshot = useSyncExternalStore(
    queue.subscribe,
    queue.getSnapshot,
    queue.getSnapshot,
  );
  const snapshot = useMemo(() => {
    // Definitive format rejections get a notice, not persistent progress or tab feedback.
    const items = queueSnapshot.items.filter(
      (item) => !isFormatRejection(item),
    );
    const rejectionCount = queueSnapshot.totalCount - items.length;
    if (rejectionCount === 0) return queueSnapshot;
    return {
      ...queueSnapshot,
      items,
      totalCount: items.length,
      finishedCount: queueSnapshot.finishedCount - rejectionCount,
      failedCount: queueSnapshot.failedCount - rejectionCount,
    };
  }, [queueSnapshot]);

  useLayoutEffect(() => {
    currentOwnerRef.current = owner;
    return () => {
      currentOwnerRef.current = null;
      batchOwnerRef.current = null;
      batchReadyKinds.current.clear();
      feedbackOwnerRef.current = null;
      pickerRef.current = null;
      reportedFailuresRef.current.clear();
      if (formatRejectionNoticeId.current !== null) {
        dismissNativeNotice(formatRejectionNoticeId.current);
        formatRejectionNoticeId.current = null;
      }
      queue.reset();
    };
  }, [owner, queue]);

  useEffect(() => {
    if (!isCurrent()) return;
    const controller = new AbortController();
    const isRuntimeCurrent = authService.captureRuntimeGuard();
    const canRestore = () =>
      !controller.signal.aborted && isCurrent() && isRuntimeCurrent();
    void listActiveContentUploadSessions({
      active: true,
      limit: 20,
      signal: controller.signal,
    })
      .then((result) => {
        if (!canRestore()) return;
        if (result.items.length > 0) batchOwnerRef.current ??= owner;
        queue.reattach(result.items);
      })
      .catch((error) => {
        if (!canRestore()) return;
        reportMobileActionFailure(error, {
          operation: "content_upload.session.restore",
          severity: "warning",
        });
      });
    return () => controller.abort();
  }, [isCurrent, owner, queue]);

  useEffect(() => {
    if (!isCurrent() || queueSnapshot !== queue.getSnapshot()) return;
    for (const item of queueSnapshot.items) {
      if (item.phase !== "failed") continue;
      const formatRejected = isFormatRejection(item);
      if (!formatRejected && !item.failure) continue;
      const reportKey = `${item.id}:${item.attempt}`;
      if (reportedFailuresRef.current.has(reportKey)) continue;
      reportedFailuresRef.current.add(reportKey);
      if (item.failure) {
        reportMobileActionFailure(item.failure, {
          operation: "content_upload.file.add",
        });
      }
      if (formatRejected) {
        const reason = describeMessage(
          "sources:uploads.errors.unsupportedFormat",
        );
        formatRejectionNoticeId.current = showNativeNotice({
          ...(queueSnapshot.totalCount === 1
            ? { title: reason, message: item.name }
            : { message: reason }),
          placement: "bottom",
          tone: "warning",
          singleLine: true,
          dedupeKey: "content-upload-format-rejection",
        });
      }
    }
    if (queueSnapshot.totalCount === 0) reportedFailuresRef.current.clear();
  }, [isCurrent, queue, queueSnapshot]);

  useEffect(() => {
    if (
      !isCurrent() ||
      queueSnapshot.totalCount === 0 ||
      queueSnapshot.isActive ||
      snapshot.failedCount > 0
    )
      return;
    // Failures that need attention remain reachable. A timer from an earlier
    // batch cannot clear a newer upload or a different account’s queue.
    const timeout = setTimeout(() => {
      if (isCurrent() && queueSnapshot === queue.getSnapshot())
        queue.clearSettled();
    }, UPLOAD_COMPLETE_DISMISS_MS);
    return () => clearTimeout(timeout);
  }, [isCurrent, queue, queueSnapshot, snapshot.failedCount]);

  const enqueueSelected = useCallback(
    (sources: readonly SelectedContentUpload<MobileContentUploadAsset>[]) => {
      if (!isCurrent()) return;
      batchOwnerRef.current ??= owner;
      feedbackOwnerRef.current = owner;
      queue.enqueue(
        sources.map(({ source, destination }) =>
          createMobileContentUploadSource(source, destination),
        ),
      );
    },
    [isCurrent, owner, queue],
  );
  const selection = useContentUploadSelection<MobileContentUploadAsset>({
    // A draft holds picker grants for one admission, not the saved account.
    scopeKey: scopeKey && `${admission.epoch}:${scopeKey}`,
    comicsEnabled,
    onConfirmed: enqueueSelected,
  });
  const requestSelection = selection.actions.request;
  const addAssets = useCallback<MobileContentUploadActions["addAssets"]>(
    (assets, destination) =>
      (isCurrent() ? requestSelection(assets, destination) : null) ?? {
        accepted: 0,
        rejected: assets.length,
      },
    [isCurrent, requestSelection],
  );
  const showSelectionNotice = useCallback(
    (destination?: ContentUploadKind, skippedCount = 0) => {
      const message = skippedCount
        ? describeMessage("sources:uploads.destination.unsupportedSkipped", {
            count: skippedCount,
            formattedCount: formatter.formatNumber(skippedCount),
          })
        : describeMessage(
            destination && (destination !== "comic" || comicsEnabled)
              ? "sources:uploads.actions.chooseAnother"
              : comicsEnabled
                ? "sources:uploads.destination.unsupportedNotice"
                : "sources:uploads.destination.unsupportedWithoutComicsNotice",
          );
      showNativeNotice({
        message,
        tone: "warning",
        placement: "bottom",
        durationMs: 5000,
        dedupeKey: skippedCount
          ? undefined
          : "content-upload-unsupported-selection",
      });
    },
    [comicsEnabled, formatter],
  );

  const pickFiles = useCallback(
    async (destination?: ContentUploadKind, targetId?: string) => {
      const isCurrentPickerPolicy = () =>
        currentPickerPolicy.current === pickerPolicy;
      if (!isCurrent() || !isCurrentPickerPolicy()) return;
      const target = targetId
        ? queue.getSnapshot().items.find((item) => item.id === targetId)
        : null;
      if (targetId && target?.phase !== "reselect") return;
      const selectedDestination = target?.contentKind ?? destination;
      if (selectedDestination === "comic" && !comicsEnabled) {
        showSelectionNotice(selectedDestination);
        return;
      }
      // Each native picker owns its target and completion. An older picker can
      // neither publish nor clear a replacement, even after A -> B -> A.
      const picker = {};
      const isRuntimeCurrent = authService.captureRuntimeGuard();
      pickerRef.current = picker;
      const ownsPicker = () =>
        pickerRef.current === picker &&
        isCurrent() &&
        isCurrentPickerPolicy() &&
        isRuntimeCurrent();
      try {
        const result = await DocumentPicker.getDocumentAsync({
          ...getMobileContentUploadPickerOptions(),
          multiple: targetId ? false : true,
        });
        if (result.canceled || !ownsPicker()) return;
        if (targetId) {
          const selected = result.assets[0];
          if (
            selected &&
            selectedDestination &&
            getAvailableContentUploadDestinations(
              selected.name,
              comicsEnabled,
            ).includes(selectedDestination)
          ) {
            const reselected = queue.reselect(
              targetId,
              createMobileContentUploadSource(selected, selectedDestination),
            );
            if (reselected) feedbackOwnerRef.current = owner;
          } else if (selected) {
            showSelectionNotice(selectedDestination);
          }
          return;
        }
        const added = requestSelection(result.assets, selectedDestination);
        if (added?.rejected) {
          showSelectionNotice(
            selectedDestination,
            added.accepted ? added.rejected : 0,
          );
        }
      } catch (error) {
        if (!ownsPicker()) return;
        const feedback = getMobileActionFailureFeedback(
          error,
          {
            titleDescriptor: describeMessage("sources:uploads.errors.title"),
            messageDescriptor: describeMessage(
              "sources:uploads.errors.defaultMessage",
            ),
          },
          { operation: "content_upload.file.select" },
        );
        showNativeNotice({
          title: feedback.titleDescriptor,
          message: feedback.messageDescriptor,
          tone: "warning",
          placement: "bottom",
          durationMs: 5000,
          dedupeKey: "content-upload-selection-failed",
        });
      } finally {
        if (pickerRef.current === picker) pickerRef.current = null;
      }
    },
    [
      comicsEnabled,
      isCurrent,
      owner,
      pickerPolicy,
      queue,
      requestSelection,
      showSelectionNotice,
    ],
  );

  const chooseFiles = useCallback(
    (destination?: ContentUploadKind) => pickFiles(destination),
    [pickFiles],
  );
  const pause = useCallback(
    (id: string) => isCurrent() && queue.pause(id),
    [isCurrent, queue],
  );
  const resume = useCallback(
    (id: string) => {
      if (!isCurrent()) return false;
      const resumed = queue.resume(id);
      if (resumed) feedbackOwnerRef.current = owner;
      return resumed;
    },
    [isCurrent, owner, queue],
  );
  const cancel = useCallback(
    (id: string) => (isCurrent() ? queue.cancel(id) : Promise.resolve(false)),
    [isCurrent, queue],
  );
  const cancelReadingBatch = useCallback(
    (id: string) => {
      if (!isCurrent()) return;
      const { items } = queue.getSnapshot();
      const current = items.find((item) => item.id === id);
      if (current?.contentKind !== "reading" || current.phase !== "uploading")
        return;
      // Cancel waiting books first to stop the queue from starting the next
      // transfer when the active request aborts.
      for (const item of items) {
        if (item.contentKind === "reading" && item.phase === "waiting") {
          void queue.cancel(item.id);
        }
      }
      void queue.cancel(id);
    },
    [isCurrent, queue],
  );
  const reselect = useCallback(
    (id: string) => {
      void pickFiles(undefined, id);
    },
    [pickFiles],
  );

  const retry = useCallback(
    (id: string) => {
      if (!isCurrent()) return false;
      const previousBatchOwner = batchOwnerRef.current;
      const previousFeedbackOwner = feedbackOwnerRef.current;
      batchOwnerRef.current = owner;
      feedbackOwnerRef.current = owner;
      const retried = queue.retry(id);
      if (!retried) {
        batchOwnerRef.current = previousBatchOwner;
        feedbackOwnerRef.current = previousFeedbackOwner;
      }
      return retried;
    },
    [isCurrent, owner, queue],
  );
  const retryAll = useCallback(() => {
    if (!isCurrent()) return 0;
    const previousBatchOwner = batchOwnerRef.current;
    const previousFeedbackOwner = feedbackOwnerRef.current;
    batchOwnerRef.current = owner;
    feedbackOwnerRef.current = owner;
    const retried = queue.retryAll();
    if (retried === 0) {
      batchOwnerRef.current = previousBatchOwner;
      feedbackOwnerRef.current = previousFeedbackOwner;
    }
    return retried;
  }, [isCurrent, owner, queue]);
  const clearSettled = useCallback(() => {
    if (isCurrent()) queue.clearSettled();
  }, [isCurrent, queue]);
  const actions = useMemo<MobileContentUploadActions>(
    () => ({
      addAssets,
      chooseFiles,
      pause,
      resume,
      cancel,
      cancelReadingBatch,
      reselect,
      retry,
      retryAll,
      clearSettled,
    }),
    [
      addAssets,
      cancel,
      cancelReadingBatch,
      chooseFiles,
      clearSettled,
      pause,
      reselect,
      resume,
      retry,
      retryAll,
    ],
  );

  return (
    <MobileContentUploadActionsContext.Provider value={actions}>
      <MobileContentUploadSnapshotContext.Provider value={snapshot}>
        {children}
        {selection.data.choices.length > 0 ? (
          <MobileContentUploadDestinationSheet
            choices={selection.data.choices}
            canConfirm={selection.data.canConfirm}
            onChoose={selection.actions.choose}
            onConfirm={selection.actions.confirm}
            onCancel={selection.actions.cancel}
          />
        ) : null}
      </MobileContentUploadSnapshotContext.Provider>
    </MobileContentUploadActionsContext.Provider>
  );
}

export function useMobileContentUploadActions(): MobileContentUploadActions {
  const context = useContext(MobileContentUploadActionsContext);
  if (!context) {
    throw new Error(
      "useMobileContentUploadActions must be used within MobileContentUploadProvider",
    );
  }
  return context;
}

export function useMobileContentUploadSnapshot(): ContentUploadQueueSnapshot {
  const context = useContext(MobileContentUploadSnapshotContext);
  if (!context) {
    throw new Error(
      "useMobileContentUploadSnapshot must be used within MobileContentUploadProvider",
    );
  }
  return context;
}

export function useMobileContentUploads(): MobileContentUploadContextValue {
  const actions = useMobileContentUploadActions();
  const snapshot = useMobileContentUploadSnapshot();
  return useMemo(() => ({ ...actions, snapshot }), [actions, snapshot]);
}
