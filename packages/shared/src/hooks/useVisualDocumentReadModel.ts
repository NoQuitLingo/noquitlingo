import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import {
  focusManager,
  onlineManager,
  type QueryClient,
} from "@tanstack/react-query";
import { useCacheAdmission } from "./useCacheAdmission";
import type { ClientReadCache } from "../clientCache/clientReadCache";
import type { CacheDenialReason, CacheResource } from "../clientCache/types";
import type { NavigationRequest } from "../clientCache/resources/navigation";
import { useClientReadQuery } from "./useClientReadQuery";
import {
  createPageProgressController,
  type PageProgressState,
  type PageProgressStore,
} from "../utils/pageProgress";
import { notifyContentProgressChanged } from "../utils/contentProgressEvents";
import { wakePageProgressSync } from "../utils/pageProgressSync";
import { rememberActiveVisual } from "../localData/features/visual";
import type { PdfManifest } from "../clientCache/resources/pdfManifest";
import type { ComicManifest } from "../clientCache/resources/comicManifest";

type VisualDocumentDirectory = PdfManifest | ComicManifest;
const empty: PageProgressState = {
  ready: false,
  resume: undefined,
  resumeUnavailable: false,
  completed: false,
  localSaveFailed: false,
  revisionChanged: false,
  denied: null,
  conflict: null,
};
const emptySnapshot = () => empty;
const noSubscribe = () => () => {};

/** Disposable directory and durable bookmark have different lifetimes. Local
 * saving never needs a live resume response; server writes are conditional. */
export function useVisualDocumentReadModel<T extends VisualDocumentDirectory>({
  cache,
  request,
  progressStore,
  sourceType,
  resource,
  sourceId,
  queryClient,
  enabled = true,
}: {
  cache: ClientReadCache;
  sourceType: "pdf" | "comic";
  resource: CacheResource<T>;
  request: NavigationRequest;
  progressStore: PageProgressStore;
  sourceId: string;
  queryClient?: QueryClient;
  enabled?: boolean;
}) {
  const manifest = useClientReadQuery({
    cache,
    queryClient,
    resource,
    queryKey: [`${sourceType}-manifest`],
    enabled: enabled && Boolean(sourceId),
  });
  const admission = useCacheAdmission(cache);
  const { scope, epoch } = admission;
  const revision = manifest.data?.metadata.document_revision;
  const pageCount = manifest.data?.metadata.page_count;
  const identity = JSON.stringify([scope, epoch, sourceId, revision]);
  const [retryEpoch, setRetryEpoch] = useState(0);
  const [owner, setOwner] = useState<{
    identity: string;
    controller: ReturnType<typeof createPageProgressController>;
  } | null>(null);
  useEffect(() => {
    if (!enabled || !scope || !revision || !pageCount) return;
    const controller = createPageProgressController({
      identity: { scope, sourceType, sourceId, revision, pageCount },
      store: progressStore,
      request,
      isCurrent: () => cache.getAdmission() === admission,
      onSynced: () => {
        if (cache.getAdmission() === admission)
          notifyContentProgressChanged({
            sourceType,
            sourceId,
            status: "progress",
            origin: "unknown",
          });
      },
    });
    let retired = false;
    const retire = () => {
      if (retired) return;
      retired = true;
      void controller.dispose().then(() => wakePageProgressSync(progressStore));
    };
    setOwner({ identity, controller });
    void controller.open();
    const focus = focusManager.subscribe((focused) => {
      if (focused) void controller.sync();
    });
    const network = onlineManager.subscribe((online) => {
      if (online) void controller.sync();
    });
    const unsubscribe = cache.subscribe((change) => {
      if (
        change.kind === "scope" ||
        (change.scope === scope &&
          change.mode !== "refresh" &&
          (!change.domains || change.domains.includes("visual-content")))
      )
        retire();
    });
    return () => {
      retire();
      focus();
      network();
      unsubscribe();
    };
  }, [
    admission,
    cache,
    enabled,
    identity,
    pageCount,
    progressStore,
    request,
    revision,
    scope,
    sourceId,
    sourceType,
    retryEpoch,
  ]);
  const controller = owner?.identity === identity ? owner.controller : null;
  const state = useSyncExternalStore(
    controller?.subscribe ?? noSubscribe,
    controller?.getSnapshot ?? emptySnapshot,
    emptySnapshot,
  );
  useEffect(() => {
    if (state.ready && manifest.data)
      void rememberActiveVisual(
        manifest.data,
        state.resume?.pageIndex ?? 0,
        cache,
      ).catch(() => undefined);
  }, [cache, state.ready, state.resume?.pageIndex, manifest.data]);
  const denyAccess = useCallback(
    async (reason: CacheDenialReason) => {
      if (scope && cache.getAdmission() === admission)
        await cache.invalidateScope(
          scope,
          ["visual-content", "ocr-result"],
          reason,
        );
    },
    [admission, cache, scope],
  );
  useEffect(() => {
    if (state.denied) void denyAccess(state.denied);
  }, [denyAccess, state.denied]);
  const refreshManifest = manifest.refetch;
  const retry = useCallback(async () => {
    if (state.revisionChanged || state.denied) {
      await refreshManifest({ cancelRefetch: false });
      setRetryEpoch((value) => value + 1);
    } else {
      await Promise.all([
        controller?.retry(),
        refreshManifest({ cancelRefetch: false }),
      ]);
    }
  }, [controller, refreshManifest, state.denied, state.revisionChanged]);
  const actions = useMemo(
    () => ({
      retry,
      retryProgress: controller?.retry,
      denyAccess,
      canWrite: controller?.canWrite ?? (() => false),
      markRevisionChanged: controller?.markRevisionChanged ?? (() => {}),
      async saveProgress(pageIndex: number) {
        if (!controller) throw new Error("Bookmark storage not ready");
        await controller.save(pageIndex);
        return { is_completed: controller.getSnapshot().completed };
      },
      chooseProgress: (choice: "local" | "remote") =>
        controller?.choose(choice) ?? Promise.resolve(undefined),
    }),
    [controller, denyAccess, retry],
  );
  return {
    data: {
      scope,
      manifest: manifest.data,
      resume: state.resume,
      resumeUnavailable:
        !state.resume && (state.resumeUnavailable || state.localSaveFailed),
      completed: state.completed,
      localReady: state.ready,
      localSaveFailed: state.localSaveFailed,
      progressConflict: state.conflict,
      error: manifest.error,
      progressError: null,
      revisionChanged: state.revisionChanged,
      loading: manifest.isLoading,
      refreshing: manifest.isFetching,
      savedPreview:
        manifest.cacheResult?.source === "disk" ||
        Boolean(manifest.cacheResult?.refreshFailed),
      identity,
    },
    actions,
  };
}
