import { useEffect, useRef, useState } from "react";
import {
  type SourceDiscoverItem,
  type SourceSubscriptionItem,
  sourcesApi,
} from "@lumoralingo/api";

import { resolveAssetUrl } from "../../utils/navHelpers";

const pickDistinct = (items: string[], count: number): string[] => {
  const unique = Array.from(
    new Set(items.filter((item) => item.trim().length > 0)),
  );
  return unique.slice(0, count);
};

const parseDiscoverDetailItemCount = (detailJson: unknown): number | null => {
  if (!detailJson || typeof detailJson !== "object") {
    return null;
  }

  const typedDetail = detailJson as Record<string, unknown>;
  const candidates = [
    typedDetail.item_count,
    typedDetail.items_count,
    typedDetail.book_count,
    typedDetail.episode_count,
  ];

  for (const value of candidates) {
    if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
      continue;
    }
    return Math.floor(value);
  }

  return null;
};

type LoadDiscoverSourceMetricsParams = {
  effectiveDiscoverItems: SourceDiscoverItem[];
  subscriptionBySourceId: Map<string, SourceSubscriptionItem>;
};

type LoadDiscoverSourceMetricsResult = {
  discoverItemCountBySourceId: Record<string, number | null>;
  discoverPreviewCoversBySourceId: Record<string, string[]>;
};

export async function loadDiscoverSourceMetrics({
  effectiveDiscoverItems,
  subscriptionBySourceId,
}: LoadDiscoverSourceMetricsParams): Promise<LoadDiscoverSourceMetricsResult> {
  const discoverItemCountBySourceId: Record<string, number | null> = {};
  const discoverPreviewCoversBySourceId: Record<string, string[]> = {};

  await Promise.all(
    effectiveDiscoverItems.map(async (item) => {
      let count: number | null = null;
      let previewCovers: string[] = [];
      const linkedSubscription = subscriptionBySourceId.get(item.source_id);

      if (linkedSubscription) {
        try {
          const shelf = await sourcesApi.getShelf(
            linkedSubscription.subscription_id,
            { includeCover: false },
          );
          if (Array.isArray(shelf.items)) {
            count = shelf.items.length;
            previewCovers = shelf.items
              .map((entry) => resolveAssetUrl(entry?.cover_url))
              .filter((cover): cover is string => Boolean(cover));
          }
        } catch {
          count = null;
        }
      }

      if (item.source_type !== "podcast" && count === null) {
        try {
          const detail = await sourcesApi.getDiscoverSourceDetail(
            item.source_id,
          );
          const detailJson = detail?.source?.detail_json;
          const detailCount = parseDiscoverDetailItemCount(detailJson);
          if (detailCount !== null) {
            count = detailCount;
          }
        } catch {
          count = null;
        }
      }

      discoverItemCountBySourceId[item.source_id] = count;
      if (item.source_type !== "podcast") {
        discoverPreviewCoversBySourceId[item.source_id] = pickDistinct(
          previewCovers,
          3,
        );
      }
    }),
  );

  return {
    discoverItemCountBySourceId,
    discoverPreviewCoversBySourceId,
  };
}

type UseDiscoverSourceMetricsParams = {
  isDiscoverMode: boolean;
  effectiveDiscoverItems: SourceDiscoverItem[];
  subscriptionBySourceId: Map<string, SourceSubscriptionItem>;
  cacheScopeKey: string;
};

export function useDiscoverSourceMetrics({
  isDiscoverMode,
  effectiveDiscoverItems,
  subscriptionBySourceId,
  cacheScopeKey,
}: UseDiscoverSourceMetricsParams) {
  const [discoverItemCountBySourceId, setDiscoverItemCountBySourceId] =
    useState<Record<string, number | null>>({});
  const [discoverPreviewCoversBySourceId, setDiscoverPreviewCoversBySourceId] =
    useState<Record<string, string[]>>({});
  const requestVersionRef = useRef(0);

  useEffect(() => {
    requestVersionRef.current += 1;
    setDiscoverItemCountBySourceId({});
    setDiscoverPreviewCoversBySourceId({});
  }, [cacheScopeKey]);

  useEffect(() => {
    if (!isDiscoverMode || effectiveDiscoverItems.length === 0) {
      return;
    }

    const requestVersion = requestVersionRef.current + 1;
    requestVersionRef.current = requestVersion;
    let cancelled = false;

    void (async () => {
      const result = await loadDiscoverSourceMetrics({
        effectiveDiscoverItems,
        subscriptionBySourceId,
      });
      if (cancelled || requestVersionRef.current !== requestVersion) {
        return;
      }

      setDiscoverItemCountBySourceId(result.discoverItemCountBySourceId);
      setDiscoverPreviewCoversBySourceId(
        result.discoverPreviewCoversBySourceId,
      );
    })();

    return () => {
      cancelled = true;
    };
  }, [effectiveDiscoverItems, isDiscoverMode, subscriptionBySourceId]);

  return {
    discoverItemCountBySourceId,
    discoverPreviewCoversBySourceId,
  };
}
