import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import * as DocumentPicker from "expo-document-picker";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useAuthStore } from "@lumoralingo/store";
import {
  ContentUploadQueue,
  type ContentUploadQueueExecutor,
  type ContentUploadQueueSnapshot,
} from "@lumoralingo/shared";

import {
  getMobileContentUploadPickerOptions,
  isSupportedContentUploadFilename,
  notifyContentUploadBatchCompleted,
  uploadMobileLearningContentAndWait,
  type MobileContentUploadAsset,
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
  ) => AddMobileContentUploadAssetsResult;
  chooseFiles: () => Promise<void>;
  retry: (id: string) => boolean;
  retryAll: () => number;
  clearSettled: () => void;
}

interface MobileContentUploadContextValue extends MobileContentUploadActions {
  snapshot: ContentUploadQueueSnapshot;
}

interface MobileContentUploadProviderProps {
  children: ReactNode;
  executor?: ContentUploadQueueExecutor<MobileContentUploadAsset>;
}

const MobileContentUploadActionsContext =
  createContext<MobileContentUploadActions | null>(null);
const MobileContentUploadSnapshotContext =
  createContext<ContentUploadQueueSnapshot | null>(null);

export function MobileContentUploadProvider({
  children,
  executor = uploadMobileLearningContentAndWait,
}: MobileContentUploadProviderProps) {
  const scopeKey = useAuthStore((state) => state.sessionScope);
  const batchScopeRef = useRef<string | null>(null);
  const previousScopeRef = useRef(scopeKey);
  const reportedFailuresRef = useRef(new Set<string>());
  const [queue] = useState(
    () =>
      new ContentUploadQueue(executor, {
        onBatchSettled: ({ readyCount }) => {
          const completedScope = batchScopeRef.current;
          batchScopeRef.current = null;
          if (readyCount > 0) {
            notifyContentUploadBatchCompleted(completedScope);
          }
        },
      }),
  );
  const snapshot = useSyncExternalStore(
    queue.subscribe,
    queue.getSnapshot,
    queue.getSnapshot,
  );

  useEffect(() => {
    if (previousScopeRef.current === scopeKey) return;
    previousScopeRef.current = scopeKey;
    batchScopeRef.current = null;
    reportedFailuresRef.current.clear();
    queue.reset();
  }, [queue, scopeKey]);

  useEffect(() => {
    if (scopeKey) return;
    batchScopeRef.current = null;
    reportedFailuresRef.current.clear();
    queue.reset();
  }, [queue, scopeKey]);

  useEffect(
    () => () => {
      queue.reset();
    },
    [queue],
  );

  useEffect(() => {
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
  }, [snapshot]);

  const addAssets = useCallback(
    (
      assets: readonly MobileContentUploadAsset[],
    ): AddMobileContentUploadAssetsResult => {
      if (!scopeKey) return { accepted: 0, rejected: assets.length };
      const accepted = assets.filter((asset) =>
        isSupportedContentUploadFilename(asset.name),
      );
      const rejected = assets.length - accepted.length;
      if (accepted.length > 0) {
        batchScopeRef.current ??= scopeKey;
        queue.enqueue(accepted);
      }
      return { accepted: accepted.length, rejected };
    },
    [queue, scopeKey],
  );

  const chooseFiles = useCallback(async () => {
    try {
      const result = await DocumentPicker.getDocumentAsync(
        getMobileContentUploadPickerOptions(),
      );
      if (result.canceled) return;
      const selection = addAssets(result.assets);
      if (selection.rejected > 0) {
        showNativeNotice({
          message: describeMessage("sources:uploads.selection.unsupported"),
          tone: "warning",
          placement: "bottom",
          durationMs: 5000,
          dedupeKey: "content-upload-unsupported-selection",
        });
      }
    } catch (error) {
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
    }
  }, [addAssets]);

  const retry = useCallback(
    (id: string) => {
      const previousBatchScope = batchScopeRef.current;
      batchScopeRef.current = scopeKey;
      const retried = queue.retry(id);
      if (!retried) batchScopeRef.current = previousBatchScope;
      return retried;
    },
    [queue, scopeKey],
  );
  const retryAll = useCallback(() => {
    const previousBatchScope = batchScopeRef.current;
    batchScopeRef.current = scopeKey;
    const retried = queue.retryAll();
    if (retried === 0) batchScopeRef.current = previousBatchScope;
    return retried;
  }, [queue, scopeKey]);
  const clearSettled = useCallback(() => queue.clearSettled(), [queue]);
  const actions = useMemo<MobileContentUploadActions>(
    () => ({ addAssets, chooseFiles, retry, retryAll, clearSettled }),
    [addAssets, chooseFiles, clearSettled, retry, retryAll],
  );

  return (
    <MobileContentUploadActionsContext.Provider value={actions}>
      <MobileContentUploadSnapshotContext.Provider value={snapshot}>
        {children}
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
