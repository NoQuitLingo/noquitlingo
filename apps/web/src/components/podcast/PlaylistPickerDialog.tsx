import { useEffect, useMemo, useState } from "react";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { Check, ListPlus, Plus } from "lucide-react";
import { Dialog, DialogButton, Input, useToast } from "../ui";
import {
  addEpisodeToPlaylist,
  createPlaylist,
  getPlaylists,
  type PodcastPlaylist,
} from "../../utils/podcastPlaylists";
import type {
  LocalPodcastEpisodeLike,
  LocalPodcastFeedLike,
} from "../../utils/podcastLocalAdapter";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";

interface PlaylistPickerDialogProps {
  isOpen: boolean;
  onClose: () => void;
  episodeId: number | null;
  episodeTitle?: string;
  episode?: LocalPodcastEpisodeLike | null;
  feed?: LocalPodcastFeedLike | null;
}

export default function PlaylistPickerDialog({
  isOpen,
  onClose,
  episodeId,
  episodeTitle,
  episode,
  feed,
}: PlaylistPickerDialogProps) {
  const { addToast } = useToast();
  const { formatter, t } = useI18n();
  const [playlists, setPlaylists] = useState<PodcastPlaylist[]>([]);
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [saving, setSaving] = useState(false);
  const [reloadVersion, setReloadVersion] = useState(0);

  useEffect(() => {
    let cancelled = false;
    if (!isOpen) {
      setNewPlaylistName("");
      return;
    }
    void getPlaylists()
      .then((data) => {
        if (!cancelled) {
          setPlaylists(data);
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "podcast:playlists.unavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:playlists.unavailableMessage",
            ),
          },
          { operation: "podcast.playlists.load_picker" },
        );
        addToast(feedback.message, "error", undefined, {
          label: t("common:actions.retry"),
          onClick: () => setReloadVersion((version) => version + 1),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [addToast, isOpen, reloadVersion]);

  const normalizedName = useMemo(
    () => newPlaylistName.trim(),
    [newPlaylistName],
  );

  function isAlreadyInPlaylist(playlist: PodcastPlaylist): boolean {
    if (episodeId == null) return false;
    return playlist.items.some((item) => item.episodeId === episodeId);
  }

  function handleClose() {
    if (!saving) onClose();
  }

  async function addToPlaylist(playlist: PodcastPlaylist) {
    if (episodeId == null) return;
    try {
      setSaving(true);
      const before = playlist.items.some(
        (item) => item.episodeId === episodeId,
      );
      if (before) {
        addToast(
          t("podcast:playlists.alreadyIn", { name: playlist.name }),
          "info",
        );
        return;
      }
      await addEpisodeToPlaylist(playlist.id, episodeId, episode, feed);
      addToast(
        t("podcast:playlists.addedTo", { name: playlist.name }),
        "success",
      );
      setPlaylists(await getPlaylists());
      onClose();
    } catch (error: unknown) {
      const feedback = resolveWebActionFailure(
        error,
        {
          titleDescriptor: describeMessage(
            "podcast:playlists.episodeNotAddedTitle",
          ),
          messageDescriptor: describeMessage(
            "podcast:playlists.episodeNotAddedMessage",
          ),
        },
        { operation: "podcast.playlist.episode.add" },
      );
      addToast(feedback.message, "error");
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateAndAdd() {
    if (!normalizedName || episodeId == null) return;
    try {
      setSaving(true);
      const playlist = await createPlaylist(normalizedName);
      await addEpisodeToPlaylist(playlist.id, episodeId, episode, feed);
      addToast(
        t("podcast:playlists.addedTo", { name: playlist.name }),
        "success",
      );
      setPlaylists(await getPlaylists());
      setNewPlaylistName("");
      onClose();
    } catch (error: unknown) {
      const feedback = resolveWebActionFailure(
        error,
        {
          titleDescriptor: describeMessage("podcast:playlists.notCreatedTitle"),
          messageDescriptor: describeMessage(
            "podcast:playlists.createAndAddFailedMessage",
          ),
        },
        { operation: "podcast.playlist.create_and_add" },
      );
      addToast(feedback.message, "error");
    } finally {
      setSaving(false);
    }
  }

  return (
    <Dialog
      isOpen={isOpen}
      onClose={handleClose}
      title={t("podcast:playlists.addTitle")}
      maxWidth="max-w-lg"
      footer={
        <>
          <DialogButton variant="ghost" onClick={handleClose} disabled={saving}>
            {t("common:actions.cancel")}
          </DialogButton>
          <DialogButton
            variant="primary"
            onClick={handleCreateAndAdd}
            disabled={!normalizedName || saving || episodeId == null}
          >
            <Plus className="me-1 inline h-4 w-4" />
            {t("podcast:playlists.createAndAdd")}
          </DialogButton>
        </>
      }
    >
      <div className="space-y-5">
        {episodeTitle && (
          <p className="line-clamp-2 text-sm text-text-secondary">
            {episodeTitle}
          </p>
        )}

        <div className="space-y-2">
          <p className="text-xs uppercase tracking-wider text-text-muted">
            {t("podcast:playlists.createNew")}
          </p>
          <Input
            placeholder={t("podcast:playlists.playlistName")}
            value={newPlaylistName}
            onChange={(e) => setNewPlaylistName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleCreateAndAdd();
              }
            }}
          />
        </div>

        <div className="space-y-2">
          <p className="text-xs uppercase tracking-wider text-text-muted">
            {t("podcast:playlists.existing")}
          </p>
          {playlists.length === 0 ? (
            <div className="rounded-xl border border-border-default bg-surface-card p-4 text-sm text-text-muted">
              {t("podcast:playlists.emptyAbove")}
            </div>
          ) : (
            <div className="max-h-56 space-y-2 overflow-y-auto pe-1">
              {playlists.map((playlist) => {
                const already = isAlreadyInPlaylist(playlist);
                return (
                  <button
                    key={playlist.id}
                    onClick={() => void addToPlaylist(playlist)}
                    className="flex w-full items-center justify-between gap-3 rounded-lg border border-border-default bg-surface-card px-3 py-2 text-start hover:bg-surface-raisedHover"
                  >
                    <div className="min-w-0">
                      <p className="truncate text-sm text-text-primary">
                        {playlist.name}
                      </p>
                      <p className="text-xs text-text-muted">
                        {t("podcast:counts.episode", {
                          count: playlist.items.length,
                          formattedCount: formatter.formatNumber(
                            playlist.items.length,
                          ),
                        })}
                      </p>
                    </div>
                    {already ? (
                      <span className="inline-flex items-center gap-1 text-[11px] text-status-success-fg">
                        <Check className="w-3.5 h-3.5" />{" "}
                        {t("podcast:playlists.added")}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[11px] text-action-primary-bg">
                        <ListPlus className="w-3.5 h-3.5" />{" "}
                        {t("podcast:playlists.add")}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </Dialog>
  );
}
