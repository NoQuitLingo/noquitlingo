import { useCallback, useEffect, useRef, useState } from "react";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@lumoralingo/i18n";

import {
  podcastReviewApi,
  type PodcastReviewInventoryResponse,
} from "@lumoralingo/api";
import { getReadingReviewQueue } from "../../utils/readingReviewAdapter";
import {
  getReviewQueue,
  shouldUseDesktopLocalLearning,
} from "../../utils/learningStateAdapter";
import {
  resolveWebActionFailure,
  reportWebActionFailure,
} from "../../utils/actionFailureReporting";
import {
  mergeReviewWorkspaceData,
  type ContentReviewWorkspaceItem,
  type ReadingReviewWorkspaceItem,
  type ReviewWorkspaceData,
  type ReviewWorkspaceInputData,
  type SentencePreviewItem,
} from "./workspaceData";

const REVIEW_WORKSPACE_REFRESH_EVENT = "lumoralingo:review-workspace-refresh";

export function requestReviewWorkspaceRefresh() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(REVIEW_WORKSPACE_REFRESH_EVENT));
}

export function useReviewWorkspaceData(initialData?: ReviewWorkspaceInputData) {
  const [data, setData] = useState<ReviewWorkspaceData>(() =>
    mergeReviewWorkspaceData(initialData),
  );
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState<MessageDescriptor | null>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);
  const retry = useCallback(
    () => setRefreshVersion((version) => version + 1),
    [],
  );
  const loadedOnceRef = useRef(Boolean(initialData));

  useEffect(() => {
    if (typeof window === "undefined") return;
    const handleRefresh = () => setRefreshVersion((version) => version + 1);
    window.addEventListener(REVIEW_WORKSPACE_REFRESH_EVENT, handleRefresh);
    return () => {
      window.removeEventListener(REVIEW_WORKSPACE_REFRESH_EVENT, handleRefresh);
    };
  }, []);

  useEffect(() => {
    if (initialData) {
      setData(mergeReviewWorkspaceData(initialData));
      setLoading(false);
      setError(null);
      return;
    }

    let cancelled = false;
    if (!loadedOnceRef.current) setLoading(true);
    setError(null);

    void (async () => {
      const localOnly = await shouldUseDesktopLocalLearning();
      if (localOnly) {
        const [sentence, reading] = await Promise.all([
          getReviewQueue(4),
          getReadingReviewQueue(20),
        ]);
        if (cancelled) return;
        setData(
          mergeReviewWorkspaceData({
            sentence: {
              dueCount: sentence.count || 0,
              items: sentence.items || [],
            },
            reading: {
              dueCount: reading.due_count || 0,
              totalCount: reading.total_count || 0,
              items: reading.items || [],
            },
            podcast: {
              dueCount: 0,
              newCount: 0,
              pendingSyncCount: 0,
              uploadFailedCount: 0,
              totalCount: 0,
              items: [],
            },
          }),
        );
        return;
      }

      const [sentenceResult, readingResult, podcastResult] =
        await Promise.allSettled([
          getReviewQueue(4) as Promise<{
            count?: number;
            items?: SentencePreviewItem[];
          }>,
          getReadingReviewQueue(20) as Promise<{
            due_count?: number;
            total_count?: number;
            items?: ReadingReviewWorkspaceItem[];
          }>,
          podcastReviewApi.getInventory(),
        ]);

      if (cancelled) return;
      const results = [sentenceResult, readingResult, podcastResult];
      const failedResults = results.filter(
        (result): result is PromiseRejectedResult =>
          result.status === "rejected",
      );
      if (failedResults.length === results.length) {
        throw failedResults[0]?.reason;
      }
      if (failedResults.length > 0) {
        failedResults.forEach((result) => {
          reportWebActionFailure(result.reason, {
            operation: "review.workspace.load_partial",
            severity: "warning",
          });
        });
      }

      setData((current) => {
        const podcast =
          podcastResult.status === "fulfilled" ? podcastResult.value : null;
        return mergeReviewWorkspaceData({
          sentence:
            sentenceResult.status === "fulfilled"
              ? {
                  dueCount: sentenceResult.value.count || 0,
                  items: sentenceResult.value.items || [],
                }
              : current.sentence,
          reading:
            readingResult.status === "fulfilled"
              ? {
                  dueCount: readingResult.value.due_count || 0,
                  totalCount: readingResult.value.total_count || 0,
                  items: readingResult.value.items || [],
                }
              : current.reading,
          podcast: podcast
            ? {
                dueCount: podcast.due_count || 0,
                newCount: podcast.new_count || 0,
                pendingSyncCount: podcast.pending_sync_count || 0,
                uploadFailedCount: podcast.upload_failed_count || 0,
                totalCount:
                  (podcast.due_count || 0) +
                  (podcast.new_count || 0) +
                  (podcast.pending_sync_count || 0),
                items: [podcast.first_due_clip, podcast.first_new_clip]
                  .filter(
                    (
                      clip,
                      index,
                      all,
                    ): clip is NonNullable<
                      PodcastReviewInventoryResponse["first_due_clip"]
                    > =>
                      Boolean(clip) &&
                      all.findIndex(
                        (candidate) => candidate?.id === clip?.id,
                      ) === index,
                  )
                  .map((clip): ContentReviewWorkspaceItem => ({
                    id: clip.id,
                    episode_id: clip.episode_id,
                    title: clip.title,
                    subtitle: clip.source_title,
                    asset_url: clip.asset_url,
                    metadata: {
                      source_title: clip.source_title,
                      thumbnail_url: `/api/podcast/episode/${clip.episode_id}/artwork?variant=thumb`,
                      image_url: `/api/podcast/episode/${clip.episode_id}/artwork?variant=large`,
                    },
                  })),
              }
            : current.podcast,
        });
      });
    })()
      .catch((nextError) => {
        if (cancelled) return;
        const feedback = resolveWebActionFailure(
          nextError,
          {
            titleDescriptor: describeMessage(
              "learning:reviewHub.unavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "learning:reviewHub.unavailableMessage",
            ),
          },
          { operation: "review.workspace.load" },
        );
        setError(feedback.messageDescriptor);
      })
      .finally(() => {
        if (!cancelled) {
          loadedOnceRef.current = true;
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [initialData, refreshVersion]);

  useEffect(() => {
    if (initialData || data.podcast.pendingSyncCount <= 0) return;
    const timer = window.setInterval(
      () => setRefreshVersion((version) => version + 1),
      4000,
    );
    return () => window.clearInterval(timer);
  }, [data.podcast.pendingSyncCount, initialData]);

  return { data, loading, error, retry };
}
