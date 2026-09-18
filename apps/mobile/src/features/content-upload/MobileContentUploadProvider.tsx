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
import { useAuthStore } from "@lumoralingo/store";
import {
  ContentUploadQueue,
  type ContentUploadQueueExecutor,
  type ContentUploadQueueSnapshot,
} from "@lumoralingo/shared";

import {
  isSupportedContentUploadFilename,
  uploadMobileLearningContentAndWait,
  type MobileContentUploadAsset,
} from "../../lib/contentUploads";
import { reportMobileActionFailure } from "../../utils/mobileActionFailure";

export type AddMobileContentUploadAssetsResult = {
  accepted: number;
  rejected: number;
};

interface MobileContentUploadContextValue {
  snapshot: ContentUploadQueueSnapshot;
  addAssets: (
    assets: readonly MobileContentUploadAsset[],
  ) => AddMobileContentUploadAssetsResult;
  retry: (id: string) => boolean;
  retryAll: () => number;
  clearSettled: () => void;
}

interface MobileContentUploadProviderProps {
  children: ReactNode;
  executor?: ContentUploadQueueExecutor<MobileContentUploadAsset>;
}

const MobileContentUploadContext =
  createContext<MobileContentUploadContextValue | null>(null);

export function MobileContentUploadProvider({
  children,
  executor = uploadMobileLearningContentAndWait,
}: MobileContentUploadProviderProps) {
  const scopeKey = useAuthStore((state) => state.sessionScope);
  const previousScopeRef = useRef(scopeKey);
  const reportedFailuresRef = useRef(new Set<string>());
  const [queue] = useState(() => new ContentUploadQueue(executor));
  const snapshot = useSyncExternalStore(
    queue.subscribe,
    queue.getSnapshot,
    queue.getSnapshot,
  );

  useEffect(() => {
    if (previousScopeRef.current === scopeKey) return;
    previousScopeRef.current = scopeKey;
    reportedFailuresRef.current.clear();
    queue.reset();
  }, [queue, scopeKey]);

  useEffect(() => {
    if (scopeKey) return;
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
      if (accepted.length > 0) queue.enqueue(accepted);
      return { accepted: accepted.length, rejected };
    },
    [queue, scopeKey],
  );

  const contextValue = useMemo<MobileContentUploadContextValue>(
    () => ({
      snapshot,
      addAssets,
      retry: (id) => queue.retry(id),
      retryAll: () => queue.retryAll(),
      clearSettled: () => queue.clearSettled(),
    }),
    [addAssets, queue, snapshot],
  );

  return (
    <MobileContentUploadContext.Provider value={contextValue}>
      {children}
    </MobileContentUploadContext.Provider>
  );
}

export function useMobileContentUploads(): MobileContentUploadContextValue {
  const context = useContext(MobileContentUploadContext);
  if (!context) {
    throw new Error(
      "useMobileContentUploads must be used within MobileContentUploadProvider",
    );
  }
  return context;
}
