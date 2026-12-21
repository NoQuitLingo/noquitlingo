import { create } from "zustand";
import { persist, createJSONStorage } from "zustand/middleware";
import { zustandStorage } from "../../lib/storage";
import type { PodcastEpisode } from "@lumoralingo/api";

type DownloadSubtitleAlignment = {
  transcriptRevision: string;
  offsetSeconds: number;
};

export interface DownloadedEpisode {
  episode: PodcastEpisode;
  localPath: string;
  size: number;
  downloadedAt: number;
  /** Unconfirmed local playback stays authoritative until the batch agrees. */
  positionConfirmed?: boolean;
  scopeId?: string;
  subtitleAlignment?: DownloadSubtitleAlignment;
}

type DownloadSubtitleAlignmentTarget = Pick<
  DownloadedEpisode,
  "localPath" | "downloadedAt"
> & {
  episodeId: number;
  scopeId: string;
};

export interface ActiveDownload {
  episodeId: number;
  episode: PodcastEpisode; // Store full episode data for display
  progress: number; // 0-1
  status: "pending" | "downloading" | "paused" | "error";
  scopeId?: string;
  error?: string;
  resumeData?: string; // For FileSystem.createDownloadResumable
}

interface DownloadState {
  downloads: Record<string, DownloadedEpisode>;
  activeDownloads: Record<string, ActiveDownload>;

  // Actions
  addDownload: (
    episode: PodcastEpisode,
    localPath: string,
    size: number,
    scopeId?: string,
  ) => void;
  removeDownload: (episodeId: number, scopeId?: string) => void;
  updateDownloadEpisode: (
    episodeId: number,
    update: Partial<PodcastEpisode>,
    scopeId?: string,
    origin?: "local" | "server",
  ) => void;
  updateDownloadSubtitleAlignment: (
    target: DownloadSubtitleAlignmentTarget,
    alignment: DownloadSubtitleAlignment | null,
  ) => void;
  updateActiveDownload: (
    episodeId: number,
    update: Partial<ActiveDownload>,
    scopeId?: string,
  ) => void;
  removeActiveDownload: (episodeId: number, scopeId?: string) => void;
}

const normalizeDownloadScopeId = (scopeId: string | null | undefined) =>
  (scopeId || "").trim();

const buildDownloadKey = (episodeId: number, scopeId?: string) => {
  const normalizedScopeId = normalizeDownloadScopeId(scopeId);
  return normalizedScopeId
    ? `${normalizedScopeId}:${episodeId}`
    : String(episodeId);
};

const entryMatchesScope = (
  item: DownloadedEpisode | ActiveDownload | undefined,
  episodeId: number,
  scopeId?: string,
) => {
  if (!item) return false;
  const normalizedScopeId = normalizeDownloadScopeId(scopeId);
  const itemScopeId = normalizeDownloadScopeId(item.scopeId);
  const itemEpisodeId = "episodeId" in item ? item.episodeId : item.episode?.id;
  if (itemEpisodeId !== episodeId) return false;
  return normalizedScopeId ? itemScopeId === normalizedScopeId : true;
};

const resolveExistingKey = <T extends DownloadedEpisode | ActiveDownload>(
  entries: Record<string, T>,
  episodeId: number,
  scopeId?: string,
) => {
  const scopedKey = buildDownloadKey(episodeId, scopeId);
  if (entries[scopedKey]) return scopedKey;

  const legacyKey = String(episodeId);
  if (!scopeId && entries[legacyKey]) return legacyKey;

  return (
    Object.entries(entries).find(([, item]) =>
      entryMatchesScope(item, episodeId, scopeId),
    )?.[0] || scopedKey
  );
};

export const useDownloadStore = create<DownloadState>()(
  persist(
    (set, get) => ({
      downloads: {},
      activeDownloads: {},

      addDownload: (episode, localPath, size, scopeId) =>
        set((state) => ({
          downloads: {
            ...state.downloads,
            [buildDownloadKey(episode.id, scopeId)]: {
              episode,
              localPath,
              size,
              downloadedAt: Date.now(),
              positionConfirmed: true,
              scopeId,
            },
          },
        })),

      removeDownload: (episodeId, scopeId) =>
        set((state) => {
          const newDownloads = { ...state.downloads };
          for (const [key, item] of Object.entries(newDownloads)) {
            if (entryMatchesScope(item, episodeId, scopeId)) {
              delete newDownloads[key];
            }
          }
          return { downloads: newDownloads };
        }),

      updateDownloadEpisode: (episodeId, update, scopeId, origin = "local") =>
        set((state) => {
          let changed = false;
          const nextDownloads = { ...state.downloads };
          for (const [key, item] of Object.entries(nextDownloads)) {
            if (!entryMatchesScope(item, episodeId, scopeId)) {
              continue;
            }

            changed = true;
            nextDownloads[key] = {
              ...item,
              ...(update.position_seconds !== undefined
                ? { positionConfirmed: origin === "server" }
                : {}),
              episode: {
                ...item.episode,
                ...update,
              },
            };
          }

          return changed ? { downloads: nextDownloads } : state;
        }),

      updateDownloadSubtitleAlignment: (target, alignment) => {
        const { episodeId, scopeId, localPath, downloadedAt } = target;
        if (
          !normalizeDownloadScopeId(scopeId) ||
          (alignment &&
            (!alignment.transcriptRevision ||
              alignment.transcriptRevision === "missing" ||
              !Number.isFinite(alignment.offsetSeconds)))
        )
          return;

        const { downloads } = get();
        const key = resolveExistingKey(downloads, episodeId, scopeId);
        const download = downloads[key];
        // A late result must never attach to a deleted or replaced copy.
        if (
          !download ||
          !entryMatchesScope(download, episodeId, scopeId) ||
          download.localPath !== localPath ||
          download.downloadedAt !== downloadedAt
        )
          return;

        const saved = download.subtitleAlignment;
        if (
          alignment
            ? saved?.transcriptRevision === alignment.transcriptRevision &&
              saved.offsetSeconds === alignment.offsetSeconds
            : !saved
        )
          return;

        set({
          downloads: {
            ...downloads,
            [key]: {
              ...download,
              subtitleAlignment: alignment
                ? {
                    transcriptRevision: alignment.transcriptRevision,
                    offsetSeconds: alignment.offsetSeconds,
                  }
                : undefined,
            },
          },
        });
      },

      updateActiveDownload: (episodeId, update, scopeId) =>
        set((state) => {
          const nextScopeId = update.scopeId ?? scopeId;
          const key = resolveExistingKey(
            state.activeDownloads,
            episodeId,
            nextScopeId,
          );
          const current = state.activeDownloads[key];
          const episode = update.episode ?? current?.episode;
          if (!episode) {
            return state;
          }

          const merged = { ...current, ...update };
          return {
            activeDownloads: {
              ...state.activeDownloads,
              [key]: {
                ...merged,
                episodeId: merged.episodeId ?? episodeId,
                episode,
                progress: merged.progress ?? 0,
                status: merged.status ?? "pending",
                scopeId: nextScopeId ?? current?.scopeId,
              },
            },
          };
        }),

      removeActiveDownload: (episodeId, scopeId) =>
        set((state) => {
          const newActive = { ...state.activeDownloads };
          for (const [key, item] of Object.entries(newActive)) {
            if (entryMatchesScope(item, episodeId, scopeId)) {
              delete newActive[key];
            }
          }
          return { activeDownloads: newActive };
        }),
    }),
    {
      name: "podcast-downloads",
      storage: createJSONStorage(() => zustandStorage),
      // Persist both completed downloads AND active downloads (for resume after reload)
      partialize: (state) => ({
        downloads: state.downloads,
        activeDownloads: state.activeDownloads,
      }),
    },
  ),
);
