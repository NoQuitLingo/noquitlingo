import type { ActiveDownload, DownloadedEpisode } from "@lumoralingo/store";

type ScopedItem = {
  scopeId?: string | null;
};

type DownloadMap = Record<string, DownloadedEpisode>;
type ActiveDownloadMap = Record<string, ActiveDownload>;

const normalizeScopeId = (scopeId: string | null | undefined) =>
  (scopeId || "").trim();

export function isPodcastDownloadInScope(
  item: ScopedItem | null | undefined,
  scopeId: string | null | undefined,
) {
  const activeScopeId = normalizeScopeId(scopeId);
  if (!activeScopeId || !item) {
    return false;
  }

  return normalizeScopeId(item.scopeId) === activeScopeId;
}

export function getScopedPodcastDownload(
  downloads: DownloadMap,
  episodeId: number,
  scopeId: string | null | undefined,
) {
  return Object.values(downloads).find(
    (download) =>
      download.episode?.id === episodeId &&
      isPodcastDownloadInScope(download, scopeId),
  );
}

export function getScopedPodcastActiveDownload(
  activeDownloads: ActiveDownloadMap,
  episodeId: number,
  scopeId: string | null | undefined,
) {
  return Object.values(activeDownloads).find(
    (activeDownload) =>
      activeDownload.episodeId === episodeId &&
      isPodcastDownloadInScope(activeDownload, scopeId),
  );
}

export function selectScopedPodcastDownloads(
  downloads: DownloadMap,
  scopeId: string | null | undefined,
) {
  return Object.values(downloads).filter((item) =>
    isPodcastDownloadInScope(item, scopeId),
  );
}

export function selectScopedPodcastActiveDownloads(
  activeDownloads: ActiveDownloadMap,
  scopeId: string | null | undefined,
) {
  return Object.values(activeDownloads).filter((item) =>
    isPodcastDownloadInScope(item, scopeId),
  );
}
