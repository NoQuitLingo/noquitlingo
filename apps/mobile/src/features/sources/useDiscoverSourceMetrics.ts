import { useEffect, useRef, useState } from "react";
import {
  type SourceDiscoverItem,
  type SourceSubscriptionItem,
  sourcesApi,
} from "@lumoralingo/api";

import { resolveAssetUrl } from "../../utils/navHelpers";

const DISCOVER_PREVIEW_FETCH_TIMEOUT_MS = 4_000;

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

const fetchDiscoverPreviewPayload = async (url: string): Promise<unknown> => {
  const controller =
    typeof AbortController !== "undefined" ? new AbortController() : undefined;
  const timeoutId = setTimeout(() => {
    controller?.abort();
  }, DISCOVER_PREVIEW_FETCH_TIMEOUT_MS);

  try {
    const response = await fetch(url, {
      credentials: "omit",
      signal: controller?.signal,
    });
    if (!response.ok) {
      return null;
    }
    return await response.json();
  } finally {
    clearTimeout(timeoutId);
  }
};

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

const resolveShelfPreviewCover = (entry: {
  cover?: { thumbnail_url?: string | null } | null;
  cover_url?: string | null;
}) => resolveAssetUrl(entry.cover?.thumbnail_url) || resolveAssetUrl(entry.cover_url);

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
            { includeCover: true },
          );
          if (Array.isArray(shelf.items)) {
            count = shelf.items.length;
            previewCovers = shelf.items
              .map((entry) => resolveShelfPreviewCover(entry))
              .filter((cover): cover is string => Boolean(cover));
          }
        } catch {
          count = null;
        }
      }

      if (
        item.source_type !== "podcast" &&
        (count === null || (!linkedSubscription && previewCovers.length === 0))
      ) {
        try {
          const detail = await sourcesApi.getDiscoverSourceDetail(
            item.source_id,
          );
          const detailJson = detail?.source?.detail_json;
          const detailCount = parseDiscoverDetailItemCount(detailJson);
          if (detailCount !== null) {
            count = detailCount;
          }
          const itemsUrl =
            detailJson && typeof detailJson === "object"
              ? (detailJson as Record<string, unknown>).items_url
              : undefined;
          const normalizedItemsUrl =
            typeof itemsUrl === "string" ? itemsUrl.trim() : "";
          if (
            !linkedSubscription &&
            normalizedItemsUrl &&
            (count === null || previewCovers.length === 0)
          ) {
            try {
              const payload = await fetchDiscoverPreviewPayload(
                normalizedItemsUrl,
              );
              const payloadCount = parseDiscoverSourceItemCount(payload);
              if (payloadCount !== null) {
                count = payloadCount;
              }
              const resolvedPayloadCovers = parseDiscoverSourceCoverCandidates(
                payload,
              )
                .map((cover) => resolveAssetUrl(cover))
                .filter((cover): cover is string => Boolean(cover));
              if (resolvedPayloadCovers.length > 0) {
                previewCovers = [...previewCovers, ...resolvedPayloadCovers];
              }
            } catch {
              // Keep the lightweight detail count when optional cover previews fail.
            }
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
