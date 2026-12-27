import { useEffect, useMemo } from "react";
import { message, type MessageDescriptor } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { useReviewHubReadModel } from "@noquitlingo/shared";
import { authFetch } from "../../api/auth";
import {
  getWebClientCache,
  getWebClientReadQueryClient,
} from "../../lib/webClientCache";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import {
  mergeReviewWorkspaceData,
  type ReviewWorkspaceInputData,
} from "./workspaceData";

const REVIEW_WORKSPACE_REFRESH_EVENT = "noquitlingo:review-workspace-refresh";
export function requestReviewWorkspaceRefresh() {
  if (typeof window !== "undefined")
    window.dispatchEvent(new Event(REVIEW_WORKSPACE_REFRESH_EVENT));
}

export function useReviewWorkspaceData(
  initialData?: ReviewWorkspaceInputData,
  podcastEnabled = true,
) {
  const { locale } = useI18n();
  const model = useReviewHubReadModel({
    cache: getWebClientCache(),
    queryClient: getWebClientReadQueryClient(),
    request: authFetch,
    locale,
    enabled: !initialData,
    podcastEnabled,
  });
  const preview = model.data;
  const retry = model.actions.retry;
  const data = useMemo(
    () =>
      mergeReviewWorkspaceData(
        initialData ?? {
          sentence: preview.sentence,
          reading: preview.reading,
          podcast: preview.podcast
            ? {
                ...preview.podcast,
                totalCount: preview.podcast.dueCount + preview.podcast.newCount,
                pendingSyncCount: preview.sync?.pendingSyncCount ?? 0,
                uploadFailedCount: preview.sync?.uploadFailedCount ?? 0,
              }
            : undefined,
        },
      ),
    [
      initialData,
      preview.sentence,
      preview.reading,
      preview.podcast,
      preview.sync,
    ],
  );
  const error: MessageDescriptor | null =
    !initialData && !preview.hasData && !preview.loading && preview.error
      ? message("learning:reviewHub.unavailableMessage")
      : null;
  useEffect(() => {
    if (!initialData && preview.error)
      reportWebActionFailure(preview.error, {
        operation: "review.workspace.load",
        severity: "warning",
      });
  }, [initialData, preview.error]);
  useEffect(() => {
    if (initialData) return;
    const refresh = () => {
      void retry();
    };
    window.addEventListener(REVIEW_WORKSPACE_REFRESH_EVENT, refresh);
    return () =>
      window.removeEventListener(REVIEW_WORKSPACE_REFRESH_EVENT, refresh);
  }, [initialData, retry]);
  return {
    data,
    error,
    errors: initialData ? undefined : preview.errors,
    retry,
    scope: preview.scope,
    loading: !initialData && preview.loading,
    complete: Boolean(initialData) || preview.complete,
    ready: {
      sentence: Boolean(initialData || preview.sentence),
      reading: Boolean(initialData || preview.reading),
      // An admitted empty preview is still usable while live sync is unknown.
      // Keep `complete` separate so it cannot imply all server work is done.
      podcast: Boolean(initialData || !podcastEnabled || preview.podcast),
    },
    resolveLaunch: initialData ? undefined : model.actions.resolveLaunch,
  };
}
