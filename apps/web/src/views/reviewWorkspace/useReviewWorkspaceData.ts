import { useEffect, useState } from "react";

import { getPodcastContentReviewQueue } from "../../utils/contentReviewAdapter";
import { getReadingReviewQueue } from "../../utils/readingReviewAdapter";
import {
  getReviewQueue,
  shouldUseDesktopLocalLearning,
} from "../../utils/learningStateAdapter";
import {
  mergeReviewWorkspaceData,
  type ContentReviewWorkspaceItem,
  type ReadingReviewWorkspaceItem,
  type ReviewWorkspaceData,
  type SentencePreviewItem,
} from "./workspaceData";

const REVIEW_WORKSPACE_REFRESH_EVENT = "lumoralingo:review-workspace-refresh";

export function requestReviewWorkspaceRefresh() {
  if (typeof window === "undefined") return;
  window.dispatchEvent(new Event(REVIEW_WORKSPACE_REFRESH_EVENT));
}

export function useReviewWorkspaceData(
  initialData?: Partial<ReviewWorkspaceData>,
) {
  const [data, setData] = useState<ReviewWorkspaceData>(() =>
    mergeReviewWorkspaceData(initialData),
  );
  const [loading, setLoading] = useState(!initialData);
  const [error, setError] = useState<unknown>(null);
  const [refreshVersion, setRefreshVersion] = useState(0);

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
    setLoading(true);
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
              totalCount: 0,
              items: [],
            },
          }),
        );
        return;
      }

      const [sentence, reading, podcast] = await Promise.all([
        getReviewQueue(4) as Promise<{
          count?: number;
          items?: SentencePreviewItem[];
        }>,
        getReadingReviewQueue(20) as Promise<{
          due_count?: number;
          total_count?: number;
          items?: ReadingReviewWorkspaceItem[];
        }>,
        getPodcastContentReviewQueue(20) as Promise<{
          due_count?: number;
          total_count?: number;
          items?: ContentReviewWorkspaceItem[];
        }>,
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
            dueCount: podcast.due_count || 0,
            totalCount: podcast.total_count || 0,
            items: podcast.items || [],
          },
        }),
      );
    })()
      .catch((nextError) => {
        if (cancelled) return;
        console.error("Failed to load review workspace data:", nextError);
        setError(nextError);
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [initialData, refreshVersion]);

  return { data, loading, error };
}
