import {
  getAudiobookMirrorKey,
  listDesktopLocalAudiobooks,
  type AudiobookAvailability,
  type AudiobookContentOrigin,
  type AudiobookLibraryItem,
} from "./audiobook";
import { desktopLocalAudiobookSharesActiveBackend } from "./audiobookLocalContent";
import type {
  NavigationContinueItem,
  NavigationSummary,
  NavigationPreview,
} from "@lumoralingo/shared/client-cache";

type SourceSummaryPreviewItem = NavigationPreview & {
  audiobook_origin?: AudiobookContentOrigin;
  audiobook_availability?: AudiobookAvailability[];
};
type SourceSummaryResponse = Omit<NavigationSummary, "collections"> & {
  collections: Record<
    keyof NavigationSummary["collections"],
    { count: number; previews: SourceSummaryPreviewItem[] }
  >;
};

export function emptySourceSummary(): SourceSummaryResponse {
  return {
    schema_version: "1.0",
    collections: {
      reading: { count: 0, previews: [] },
      podcast: { count: 0, previews: [] },
      audiobook: { count: 0, previews: [] },
      "visual-reading": { count: 0, previews: [] },
    },
  };
}

export async function loadDesktopNavigationCatalog(isCurrent: () => boolean) {
  const sharesActiveBackend = await desktopLocalAudiobookSharesActiveBackend();
  if (sharesActiveBackend || !isCurrent()) return null;
  return listDesktopLocalAudiobooks();
}

export function retainAudiobookContinueOrigin(
  item: NavigationContinueItem,
): NavigationContinueItem {
  if (
    item.source_type !== "audiobook" ||
    /(?:^|[?&])origin=(?:local|remote|auto)(?:&|$)/.test(item.path)
  )
    return item;
  const isDeviceLocal =
    item.id.startsWith("audiobook:local:") ||
    item.source_card_id?.startsWith("audiobook:local:") ||
    item.content_id.startsWith("@device-local/");
  const hashIndex = item.path.indexOf("#");
  const path = hashIndex >= 0 ? item.path.slice(0, hashIndex) : item.path;
  const hash = hashIndex >= 0 ? item.path.slice(hashIndex) : "";
  const separator = path.includes("?") ? "&" : "?";
  return {
    ...item,
    // Origin-less historical cursors belong to the active backend, not the
    // Desktop local-first fallback. Preserve this at the platform boundary.
    path: `${path}${separator}origin=${isDeviceLocal ? "local" : "remote"}${hash}`,
  };
}

function audiobookAvailabilityLabel(
  availability: AudiobookAvailability[],
): string {
  const isLocal = availability.includes("local");
  const isRemote = availability.includes("remote");
  return isLocal && isRemote
    ? "This computer + remote server"
    : isLocal
      ? "This computer"
      : "Remote server";
}

function audiobookPreviewFromCatalog(
  item: AudiobookLibraryItem,
): SourceSummaryPreviewItem {
  return {
    id:
      item.origin === "local"
        ? `audiobook:local:${item.id}`
        : `audiobook:${item.id}`,
    source_type: "audiobook",
    item_id: item.id,
    title: item.title,
    subtitle: audiobookAvailabilityLabel(item.availability),
    cover_url: item.cover_image_url,
    summary: item.description || "Audiobook with saved listening progress.",
    stat:
      typeof item.track_count === "number"
        ? `${item.track_count} ${item.track_count === 1 ? "track" : "tracks"}`
        : "Ready",
    canonical_id: item.canonical_id,
    track_count: item.track_count,
    audiobook_origin: item.origin,
    audiobook_availability: item.availability,
  };
}

export function mergeDesktopAudiobooksIntoSourceSummary(
  summary: SourceSummaryResponse,
  catalog: AudiobookLibraryItem[],
  options?: { previewLimit?: number; sharesActiveBackend?: boolean },
): SourceSummaryResponse {
  const currentCollection = summary.collections?.audiobook;
  if (!currentCollection) return summary;
  const previewLimit = Math.max(
    0,
    Math.floor(options?.previewLimit ?? currentCollection.previews.length),
  );
  // The indexed source summary already describes this same media plane.
  if (options?.sharesActiveBackend) return summary;
  const remotePreviews = currentCollection.previews.map((preview) => {
    const availability = preview.audiobook_availability ?? ["remote"];
    return {
      ...preview,
      subtitle: audiobookAvailabilityLabel(availability),
      audiobook_origin: preview.audiobook_origin ?? "remote",
      audiobook_availability: availability,
    };
  });
  const remoteByIdentity = new Map<string, SourceSummaryPreviewItem>();
  for (const preview of remotePreviews) {
    const key = getAudiobookMirrorKey({
      id: preview.item_id,
      canonical_id: preview.canonical_id?.trim() || undefined,
      track_count: preview.track_count ?? undefined,
    });
    if (key) remoteByIdentity.set(key, preview);
  }
  const consumedRemoteKeys = new Set<string>();
  const localPreviews = catalog.map((item) => {
    const key = getAudiobookMirrorKey(item);
    const remotePreview = key ? remoteByIdentity.get(key) : undefined;
    if (!key || !remotePreview) return audiobookPreviewFromCatalog(item);
    consumedRemoteKeys.add(key);
    const mergedPreview = audiobookPreviewFromCatalog({
      ...item,
      availability: ["local", "remote"],
      origin: "auto",
    });
    return {
      ...remotePreview,
      ...mergedPreview,
      cover_url: mergedPreview.cover_url || remotePreview.cover_url,
      thumbnail_url: mergedPreview.thumbnail_url || remotePreview.thumbnail_url,
    };
  });
  const remainingRemotePreviews = remotePreviews.filter((preview) => {
    const key = getAudiobookMirrorKey({
      id: preview.item_id,
      canonical_id: preview.canonical_id?.trim() || undefined,
      track_count: preview.track_count ?? undefined,
    });
    return !key || !consumedRemoteKeys.has(key);
  });
  return {
    ...summary,
    collections: {
      ...summary.collections,
      audiobook: {
        count:
          currentCollection.count + catalog.length - consumedRemoteKeys.size,
        previews: [...localPreviews, ...remainingRemotePreviews].slice(
          0,
          previewLimit,
        ),
      },
    },
  };
}
