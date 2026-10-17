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
import {
  authService,
  getContentUploadDestinations,
  type ContentUploadKind,
} from "@lumoralingo/api";
import { MobileContentUploadDestinationSheet } from "./MobileContentUploadDestinationSheet";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useAuthStore } from "@lumoralingo/store";
import {
  ContentUploadQueue,
  useContentUploadSelection,
  type SelectedContentUpload,
  type ContentUploadQueueExecutor,
  type ContentUploadQueueSnapshot,
} from "@lumoralingo/shared";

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
import { showNativeNotice } from "../../components/ui/nativeNotice";
import {
  getMobileActionFailureFeedback,
  reportMobileActionFailure,
} from "../../utils/mobileActionFailure";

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
  reselect: (id: string) => void;
  retry: (id: string) => boolean;
  retryAll: () => number;
  clearSettled: () => void;
}

interface MobileContentUploadContextValue extends MobileContentUploadActions {
  snapshot: ContentUploadQueueSnapshot;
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
  const scopeKey = useAuthStore((state) => state.sessionScope);
  const owner = useMemo(() => {
    const isRuntimeCurrent = authService.captureRuntimeGuard();
    return {
      scopeKey,
      isCurrent: () =>
        Boolean(scopeKey) &&
        useAuthStore.getState().sessionScope === scopeKey &&
        isRuntimeCurrent(),
    };
  }, [scopeKey]);
  const currentOwnerRef = useRef<typeof owner | null>(null);
  const batchOwnerRef = useRef<typeof owner | null>(null);
  const feedbackOwnerRef = useRef<typeof owner | null>(null);
  const pickerRef = useRef<object | null>(null);
  const reportedFailuresRef = useRef(new Set<string>());
  const isCurrent = useCallback(
    () => currentOwnerRef.current === owner && owner.isCurrent(),
    [owner],
  );
  const [queue] = useState(
    () =>
      new ContentUploadQueue(executor, {
        cancelSession: (session, options) =>
          cancelContentUploadSession(session, options),
        onBatchSettled: ({ readyCount, failedCount }) => {
          const completedOwner = batchOwnerRef.current;
          const feedbackOwner = feedbackOwnerRef.current;
          batchOwnerRef.current = null;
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
            completedOwner &&
            currentOwnerRef.current === completedOwner &&
            completedOwner.isCurrent()
          ) {
            notifyContentUploadBatchCompleted(completedOwner.scopeKey);
          }
        },
      }),
  );
  const snapshot = useSyncExternalStore(
    queue.subscribe,
    queue.getSnapshot,
    queue.getSnapshot,
  );

  useLayoutEffect(() => {
    currentOwnerRef.current = owner;
    return () => {
      currentOwnerRef.current = null;
      batchOwnerRef.current = null;
      feedbackOwnerRef.current = null;
      pickerRef.current = null;
      reportedFailuresRef.current.clear();
      queue.reset();
    };
  }, [owner, queue]);

  useEffect(() => {
    if (!isCurrent()) return;
    const controller = new AbortController();
    void listActiveContentUploadSessions({
      active: true,
      limit: 20,
      signal: controller.signal,
    })
      .then((result) => {
        if (controller.signal.aborted || !isCurrent()) return;
        if (result.items.length > 0) batchOwnerRef.current ??= owner;
        queue.reattach(result.items);
      })
      .catch((error) => {
        if (controller.signal.aborted || !isCurrent()) return;
        reportMobileActionFailure(error, {
          operation: "content_upload.session.restore",
          severity: "warning",
        });
      });
    return () => controller.abort();
  }, [isCurrent, owner, queue]);

  useEffect(() => {
    if (!isCurrent() || snapshot !== queue.getSnapshot()) return;
    for (const item of snapshot.items) {
      if (item.phase !== "failed" || !item.failure) continue;
      const reportKey = `${item.id}:${item.attempt}`;
      if (reportedFailuresRef.current.has(reportKey)) continue;
      reportedFailuresRef.current.add(reportKey);
      reportMobileActionFailure(item.failure, {
        operation: "content_upload.file.add",
      });
    }
    if (snapshot.totalCount === 0) reportedFailuresRef.current.clear();
  }, [isCurrent, queue, snapshot]);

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
    scopeKey,
    onConfirmed: enqueueSelected,
  });
  const addAssets = selection.actions.request;

  const pickFiles = useCallback(
    async (destination?: ContentUploadKind, targetId?: string) => {
      if (!isCurrent()) return;
      const target = targetId
        ? queue.getSnapshot().items.find((item) => item.id === targetId)
        : null;
      if (targetId && target?.phase !== "reselect") return;
      const selectedDestination = target?.contentKind ?? destination;
      // Each native picker owns its target and completion. An older picker can
      // neither publish nor clear a replacement, even after A -> B -> A.
      const picker = {};
      pickerRef.current = picker;
      const ownsPicker = () => pickerRef.current === picker && isCurrent();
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
            getContentUploadDestinations(selected.name).includes(
              selectedDestination,
            )
          ) {
            const reselected = queue.reselect(
              targetId,
              createMobileContentUploadSource(selected, selectedDestination),
            );
            if (reselected) feedbackOwnerRef.current = owner;
          } else if (selected) {
            showNativeNotice({
              message: describeMessage(
                "sources:uploads.destination.unsupported",
              ),
              tone: "warning",
              placement: "bottom",
              durationMs: 5000,
              dedupeKey: "content-upload-unsupported-selection",
            });
          }
          return;
        }
        const added = addAssets(result.assets, selectedDestination);
        if (added.rejected > 0) {
          showNativeNotice({
            message: describeMessage("sources:uploads.destination.unsupported"),
            tone: "warning",
            placement: "bottom",
            durationMs: 5000,
            dedupeKey: "content-upload-unsupported-selection",
          });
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
    [addAssets, isCurrent, owner, queue],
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
      reselect,
      retry,
      retryAll,
      clearSettled,
    }),
    [
      addAssets,
      cancel,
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
