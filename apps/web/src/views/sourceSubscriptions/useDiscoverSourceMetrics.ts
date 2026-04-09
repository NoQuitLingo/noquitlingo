import { useEffect, useRef, useState } from "react";
import {
  type SourceDiscoverItem,
  type SourceSubscriptionItem,
  sourcesApi,
} from "@lumoralingo/api";
import { resolveCoverImageUrl } from "../../utils/mediaUrl";

const parseDiscoverSourceCoverCandidates = (payload: unknown): string[] => {
  if (!payload || typeof payload !== "object") {
    return [];
  }
  const typedPayload = payload as Record<string, unknown>;
  const entries = Array.isArray(typedPayload.items)
    ? typedPayload.items
    : Array.isArray(typedPayload.books)
      ? typedPayload.books
      : [];

  const covers: string[] = [];
  for (const entry of entries) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const cover = (entry as Record<string, unknown>).cover_url;
    if (typeof cover === "string" && cover.trim()) {
      covers.push(cover.trim());
    }
  }
  return covers;
};

const pickRandomDistinct = (items: string[], count: number): string[] => {
  const unique = Array.from(
    new Set(items.filter((item) => item.trim().length > 0)),
  );
  if (unique.length <= count) {
    return unique;
  }

  const pool = [...unique];
  for (let index = pool.length - 1; index > 0; index -= 1) {
    const swapIndex = Math.floor(Math.random() * (index + 1));
    const current = pool[index];
    pool[index] = pool[swapIndex];
    pool[swapIndex] = current;
  }
  return pool.slice(0, count);
};

const parseDiscoverSourceItemCount = (payload: unknown): number | null => {
  if (!payload || typeof payload !== "object") {
    return null;
  }

  const typedPayload = payload as Record<string, unknown>;
  if (Array.isArray(typedPayload.items)) {
    return typedPayload.items.length;
  }
  if (Array.isArray(typedPayload.books)) {
    return typedPayload.books.length;
  }
  return null;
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
    if (typeof value !== "number" || !Number.isFinite(value)) {
      continue;
    }
    if (value < 0) {
      continue;
    }
    return Math.floor(value);
  }

  return null;
};

interface UseDiscoverSourceMetricsParams {
  isDiscoverMode: boolean;
  effectiveDiscoverItems: SourceDiscoverItem[];
  subscriptionBySourceId: Map<string, SourceSubscriptionItem>;
  cacheScopeKey: string;
}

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
  const discoverCountInFlightRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    discoverCountInFlightRef.current = new Set();
    setDiscoverItemCountBySourceId({});
    setDiscoverPreviewCoversBySourceId({});
  }, [cacheScopeKey]);

  useEffect(() => {
    if (!isDiscoverMode || effectiveDiscoverItems.length === 0) {
      return;
    }

    const targets = effectiveDiscoverItems.filter((item) => {
      const hasCount =
        discoverItemCountBySourceId[item.source_id] !== undefined;
      const hasPreviewCovers =
        discoverPreviewCoversBySourceId[item.source_id] !== undefined;
      if (item.source_type === "podcast") {
        if (hasCount) {
          return false;
        }
      } else if (hasCount && hasPreviewCovers) {
        return false;
      }
      if (discoverCountInFlightRef.current.has(item.source_id)) {
        return false;
      }
      return true;
    });

    if (targets.length === 0) {
      return;
    }

    const inFlightSet = discoverCountInFlightRef.current;
    targets.forEach((item) => {
      inFlightSet.add(item.source_id);
    });

    let cancelled = false;
    void (async () => {
      const updates: Record<string, number | null> = {};
      const coverUpdates: Record<string, string[]> = {};

      await Promise.all(
        targets.map(async (item) => {
          let count: number | null = null;
          let previewCovers: string[] = [];
          const linkedSubscription = subscriptionBySourceId.get(item.source_id);

          if (linkedSubscription) {
            try {
              const shelf = await sourcesApi.getShelf(
                linkedSubscription.subscription_id,
              );
              if (Array.isArray(shelf.items)) {
                count = shelf.items.length;
                previewCovers = shelf.items
                  .map((entry) => resolveCoverImageUrl(entry?.cover_url))
                  .filter(
                    (cover): cover is string =>
                      typeof cover === "string" && cover.length > 0,
                  );
              }
            } catch {
              count = null;
            }
          }

          if (
            item.source_type !== "podcast" &&
            (count === null || previewCovers.length === 0)
          ) {
            try {
              const detail = await sourcesApi.getDiscoverSourceDetail(
                item.source_id,
              );
              const detailJson = detail?.source?.detail_json;
              count = parseDiscoverDetailItemCount(detailJson);
              const itemsUrl =
                detailJson && typeof detailJson === "object"
                  ? (detailJson as Record<string, unknown>).items_url
                  : undefined;
              const normalizedItemsUrl =
                typeof itemsUrl === "string" ? itemsUrl.trim() : "";
              if (
                normalizedItemsUrl &&
                (count === null || previewCovers.length === 0)
              ) {
                const response = await fetch(normalizedItemsUrl, {
                  credentials: "omit",
                });
                if (response.ok) {
                  const payload = (await response.json()) as unknown;
                  count = parseDiscoverSourceItemCount(payload);
                  const resolvedPayloadCovers =
                    parseDiscoverSourceCoverCandidates(payload)
                      .map((cover) => resolveCoverImageUrl(cover))
                      .filter(
                        (cover): cover is string =>
                          typeof cover === "string" && cover.length > 0,
                      );
                  if (resolvedPayloadCovers.length > 0) {
                    previewCovers = Array.from(
                      new Set([...previewCovers, ...resolvedPayloadCovers]),
                    );
                  }
                }
              }
            } catch {
              count = null;
            }
          }

          updates[item.source_id] = count;
          if (item.source_type !== "podcast") {
            coverUpdates[item.source_id] = pickRandomDistinct(previewCovers, 3);
          }
        }),
      );

      targets.forEach((item) => {
        inFlightSet.delete(item.source_id);
      });

      if (cancelled || Object.keys(updates).length === 0) {
        return;
      }
      setDiscoverItemCountBySourceId((prev) => ({
        ...prev,
        ...updates,
      }));
      setDiscoverPreviewCoversBySourceId((prev) => ({
        ...prev,
        ...coverUpdates,
      }));
    })();

    return () => {
      cancelled = true;
      targets.forEach((item) => {
        inFlightSet.delete(item.source_id);
      });
    };
  }, [
    discoverItemCountBySourceId,
    discoverPreviewCoversBySourceId,
    effectiveDiscoverItems,
    isDiscoverMode,
    subscriptionBySourceId,
  ]);

  return {
    discoverItemCountBySourceId,
    discoverPreviewCoversBySourceId,
  };
}
