import { useCallback, useEffect, useState } from "react";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { useNavigate } from "react-router-dom";
import { ListMusic, Plus } from "lucide-react";
import PodcastLayout from "../../components/podcast/PodcastLayout";
import PodcastPlaylistRailRow from "../../components/podcast/PodcastPlaylistRailRow";
import * as podcastApi from "../../api/podcast";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { usePodcast } from "../../context/PodcastContext";
import {
  createPlaylist,
  deletePlaylist,
  getPlaylists,
  renamePlaylist,
  type PodcastPlaylist,
} from "../../utils/podcastPlaylists";
import { isDesktopRuntime } from "../../utils/desktopBridge";
import { getLocalPodcastEpisodesBatch } from "../../utils/podcastLocalAdapter";
import {
  buildPodcastPlaylistCoverMap,
  getPodcastPlaylistCoverEpisodeIds,
} from "../../utils/podcastPlaylistCovers";
import { Dialog, DialogButton, Input, useToast } from "../../components/ui";
import { getErrorMessage } from "./podcastFeedFormat";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";
import "../../components/ui/navigationEntrance.css";
import { useDetailedActivitySource } from "../../currentActivity/useDetailedActivitySource";
import { reportWebActionFailure } from "../../utils/actionFailureReporting";
import { readPodcastPreview } from "../../lib/podcastPreviewRead";

interface EpisodeBatchItem {
  episode: {
    id: number;
    title: string;
    audio_url: string;
    image_url?: string | null;
    artwork?: {
      thumbnail_url?: string | null;
      image_url?: string | null;
      version?: string | null;
    } | null;
    published_at?: string | null;
    position_seconds?: number;
  };
  feed: {
    id: number;
    title: string;
    image_url?: string | null;
    artwork?: {
      thumbnail_url?: string | null;
      image_url?: string | null;
      version?: string | null;
    } | null;
  };
}

export default function PodcastPlaylistsView() {
  const navigate = useNavigate();
  const { addToast } = useToast();
  const { formatter, t } = useI18n();
  const { playEpisode } = usePodcast();
  const [playlists, setPlaylists] = useState<PodcastPlaylist[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [playlistCoverUrls, setPlaylistCoverUrls] = useState<
    Record<string, string[]>
  >({});
  const [isCreateOpen, setIsCreateOpen] = useState(false);
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [deletingPlaylistId, setDeletingPlaylistId] = useState<string | null>(
    null,
  );
  const [playingPlaylistId, setPlayingPlaylistId] = useState<string | null>(
    null,
  );
  const showLoading = useDelayedLoading(loading);
  const desktopRuntimeState = useOptionalDesktopRuntime();
  const localOnlyMode =
    isDesktopRuntime() &&
    desktopRuntimeState?.desktopRuntimeMode === "local-only";

  const loadPlaylists = useCallback(async () => {
    try {
      setLoading(true);
      setLoadError(null);
      setPlaylists(await getPlaylists());
    } catch (error: unknown) {
      setLoadError(
        getErrorMessage(
          error,
          describeMessage("podcast:playlists.unavailableMessage"),
          "podcast.playlists.load",
        ),
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadPlaylists();
  }, [loadPlaylists]);

  useEffect(() => {
    let cancelled = false;
    const episodeIds = getPodcastPlaylistCoverEpisodeIds(playlists);
    if (episodeIds.length === 0) {
      setPlaylistCoverUrls({});
      return;
    }

    async function loadPlaylistCovers() {
      try {
        const covers = localOnlyMode
          ? buildPodcastPlaylistCoverMap(
              playlists,
              await getLocalPodcastEpisodesBatch(episodeIds),
            )
          : await readPodcastPreview(
              [
                "playlist-covers",
                playlists.map((playlist) => [
                  playlist.id,
                  getPodcastPlaylistCoverEpisodeIds([playlist]),
                ]),
              ],
              "podcast-catalog",
              async () =>
                buildPodcastPlaylistCoverMap(
                  playlists,
                  await podcastApi.getEpisodesBatch(episodeIds),
                ),
              5 * 60_000,
            );
        if (!cancelled) setPlaylistCoverUrls(covers);
      } catch (error) {
        if (!cancelled) {
          reportWebActionFailure(error, {
            operation: "podcast.playlists.covers.load",
            severity: "warning",
          });
          setPlaylistCoverUrls({});
        }
      }
    }

    void loadPlaylistCovers();
    return () => {
      cancelled = true;
    };
  }, [localOnlyMode, playlists]);

  async function handleCreate() {
    const name = newPlaylistName.trim();
    if (!name) return;
    try {
      const playlist = await createPlaylist(name);
      await loadPlaylists();
      addToast(t("podcast:playlists.created"), "success");
      setIsCreateOpen(false);
      setNewPlaylistName("");
      navigate(`/podcast/playlist/${playlist.id}`);
    } catch (error: unknown) {
      addToast(
        getErrorMessage(
          error,
          describeMessage("podcast:playlists.createAndAddFailedMessage"),
          "podcast.playlist.create",
        ),
        "error",
      );
    }
  }

  async function handleDeleteConfirmed(playlist: PodcastPlaylist) {
    if (deletingPlaylistId) return;

    try {
      setDeletingPlaylistId(playlist.id);
      await deletePlaylist(playlist.id, playlist.name);
      setPlaylists((current) =>
        current.filter((item) => item.id !== playlist.id),
      );
      addToast(t("podcast:playlists.deleted"), "info");
    } catch (error: unknown) {
      addToast(
        getErrorMessage(
          error,
          describeMessage("podcast:playlists.deleteFailedRetained"),
          "podcast.playlist.delete",
        ),
        "error",
      );
    } finally {
      setDeletingPlaylistId(null);
    }
  }

  async function handleRenamePlaylist(playlist: PodcastPlaylist, name: string) {
    try {
      const renamedPlaylist = await renamePlaylist(playlist.id, name);
      setPlaylists((current) =>
        current.map((item) =>
          item.id === renamedPlaylist.id ? renamedPlaylist : item,
        ),
      );
      addToast(t("podcast:playlists.renamed"), "success");
    } catch (error: unknown) {
      addToast(
        getErrorMessage(
          error,
          describeMessage("podcast:playlists.renameFailed"),
          "podcast.playlist.rename",
        ),
        "error",
      );
      throw error;
    }
  }

  async function handlePlayFromTop(playlist: PodcastPlaylist) {
    if (playingPlaylistId || playlist.items.length === 0) return;

    try {
      setPlayingPlaylistId(playlist.id);
      const episodeIds = playlist.items.map((item) => item.episodeId);
      const data = localOnlyMode
        ? await getLocalPodcastEpisodesBatch(episodeIds)
        : ((await podcastApi.getEpisodesBatch(
            episodeIds,
          )) as EpisodeBatchItem[]);
      const indexMap = new Map<number, number>();
      episodeIds.forEach((id, index) => indexMap.set(id, index));
      const sorted = [...data].sort(
        (a, b) =>
          (indexMap.get(a.episode.id) ?? Number.MAX_SAFE_INTEGER) -
          (indexMap.get(b.episode.id) ?? Number.MAX_SAFE_INTEGER),
      );
      const firstItem = sorted[0];
      if (!firstItem) return;

      await playEpisode(
        firstItem.episode,
        firstItem.feed,
        0,
        sorted.map((item) => ({ episode: item.episode, feed: item.feed })),
        {
          mode: "playlist",
          playlistId: playlist.id,
          playlistName: playlist.name,
          sourceName: playlist.name,
        },
      );
    } catch (error: unknown) {
      addToast(
        getErrorMessage(
          error,
          describeMessage("podcast:playlists.playStartFailed"),
          "podcast.playlist.play",
        ),
        "error",
      );
    } finally {
      setPlayingPlaylistId(null);
    }
  }

  useDetailedActivitySource({
    ownerId: "web:podcast-playlists",
    domain: "podcast",
    activity: "browsing",
    title: t("podcast:playlists.activityTitle"),
    data: {
      view: "playlists",
      loading,
      playlistCount: playlists.length,
      playlists: playlists.slice(0, 12).map((playlist) => ({
        id: playlist.id,
        name: playlist.name,
        episodeCount: playlist.items.length,
      })),
      createDialogOpen: isCreateOpen,
      createDraftLength: isCreateOpen ? newPlaylistName.length : undefined,
      deletingPlaylistId: deletingPlaylistId || undefined,
      playingPlaylistId: playingPlaylistId || undefined,
      runtimeMode: localOnlyMode ? "local-only" : "connected",
    },
  });

  return (
    <PodcastLayout title={t("podcast:tabs.playlists")}>
      <div className="flex items-center justify-between mb-6">
        <p className="text-sm text-text-muted">
          {t("podcast:counts.playlist", {
            count: playlists.length,
            formattedCount: formatter.formatNumber(playlists.length),
          })}
        </p>
        <button
          onClick={() => setIsCreateOpen(true)}
          className="inline-flex items-center gap-1.5 rounded-lg bg-action-primary-bg px-3 py-1.5 text-sm font-semibold text-text-inverse"
        >
          <Plus className="h-3.5 w-3.5" />
          {t("podcast:playlists.newPlaylist")}
        </button>
      </div>

      {loading && playlists.length === 0 ? (
        <div className="min-h-5" aria-live="polite">
          {showLoading ? (
            <span className="text-text-muted">
              {t("podcast:playlists.loading")}
            </span>
          ) : null}
        </div>
      ) : loadError && playlists.length === 0 ? (
        <div
          role="alert"
          className="navigation-content-entrance rounded-2xl border border-status-error-fg/25 bg-status-error-fg/5 p-6 text-center"
        >
          <h2 className="font-semibold text-text-primary">
            {t("podcast:playlists.unavailableTitle")}
          </h2>
          <p className="mt-2 text-sm text-text-secondary">{loadError}</p>
          <button
            type="button"
            onClick={() => void loadPlaylists()}
            className="mt-4 rounded-full bg-action-primary-bg px-4 py-2 text-sm font-semibold text-text-inverse"
          >
            {t("common:actions.retry")}
          </button>
        </div>
      ) : playlists.length === 0 ? (
        <div className="navigation-content-entrance text-center py-16 space-y-4">
          <ListMusic className="mx-auto h-12 w-12 text-text-muted" />
          <h3 className="text-lg text-text-primary">
            {t("podcast:playlists.emptyTitle")}
          </h3>
          <p className="text-sm text-text-muted">
            {t("podcast:playlists.emptyFeedMessage")}
          </p>
        </div>
      ) : (
        <div className="navigation-content-entrance divide-y divide-border-subtle border-y border-border-default lg:grid lg:grid-cols-[repeat(auto-fill,minmax(240px,1fr))] lg:gap-x-16 lg:gap-y-12 lg:divide-y-0 lg:border-y-0">
          {playlists.map((playlist) => (
            <PodcastPlaylistRailRow
              key={playlist.id}
              playlist={playlist}
              coverImageUrls={playlistCoverUrls[playlist.id]}
              isPlaying={playingPlaylistId === playlist.id}
              isPlaybackDisabled={playingPlaylistId !== null}
              isDeleting={deletingPlaylistId === playlist.id}
              onOpenPlaylist={(item) =>
                navigate(`/podcast/playlist/${item.id}`)
              }
              onPlayFromTop={(item) => void handlePlayFromTop(item)}
              onRenamePlaylist={handleRenamePlaylist}
              onDeletePlaylist={(item) => void handleDeleteConfirmed(item)}
            />
          ))}
        </div>
      )}

      <Dialog
        isOpen={isCreateOpen}
        onClose={() => setIsCreateOpen(false)}
        title={t("podcast:playlists.createTitle")}
        footer={
          <>
            <DialogButton
              variant="ghost"
              onClick={() => setIsCreateOpen(false)}
            >
              {t("common:actions.cancel")}
            </DialogButton>
            <DialogButton
              variant="primary"
              onClick={() => void handleCreate()}
              disabled={!newPlaylistName.trim()}
            >
              {t("podcast:playlists.createAction")}
            </DialogButton>
          </>
        }
      >
        <Input
          placeholder={t("podcast:playlists.playlistName")}
          value={newPlaylistName}
          onChange={(e) => setNewPlaylistName(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              void handleCreate();
            }
          }}
        />
      </Dialog>
    </PodcastLayout>
  );
}
