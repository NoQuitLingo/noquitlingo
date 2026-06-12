import { useEffect, useState } from "react";

import { apiGet } from "../../api/auth";
import {
  mergeReviewWorkspaceData,
  type ContentReviewWorkspaceItem,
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

    void Promise.all([
      apiGet("/api/review/queue?limit=4") as Promise<{
        count?: number;
        items?: SentencePreviewItem[];
      }>,
      apiGet("/api/content-review/reading/queue?limit=20") as Promise<{
        due_count?: number;
        total_count?: number;
        items?: ContentReviewWorkspaceItem[];
      }>,
      apiGet("/api/content-review/podcast/queue?limit=20") as Promise<{
        due_count?: number;
        total_count?: number;
        items?: ContentReviewWorkspaceItem[];
      }>,
    ])
      .then(([sentence, reading, podcast]) => {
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
      })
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
