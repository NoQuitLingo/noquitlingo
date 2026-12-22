import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "@noquitlingo/api";
import {
  message as describeMessage,
  type MessageDescriptor,
} from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import { Check, ListPlus, Plus } from "lucide-react";
import { Dialog, DialogButton, Input, useToast } from "../ui";
import { ToastNotice } from "../ui/Toast";
import { useDelayedLoading } from "../../hooks/useDelayedLoading";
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
import {
  reportWebActionFailure,
  resolveWebActionFailure,
} from "../../utils/actionFailureReporting";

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
  const { addToast, dismissToast } = useToast();
  const { formatMessage, formatter, t } = useI18n();
  const [playlistLoadFailure, setPlaylistLoadFailure] =
    useState<MessageDescriptor | null>(null);
  const playlistNoticeRef = useRef<HTMLDivElement>(null);
  const clearPlaylistLoadFailure = useCallback(() => {
    const notice = playlistNoticeRef.current;
    if (notice?.contains(document.activeElement)) {
      // The focused action is about to unmount; keep focus in the open dialog.
      notice.closest<HTMLElement>('[role="dialog"]')?.focus({
        preventScroll: true,
      });
    }
    setPlaylistLoadFailure(null);
  }, []);
  const [playlists, setPlaylists] = useState<PodcastPlaylist[]>([]);
  const [newPlaylistName, setNewPlaylistName] = useState("");
  const [saving, setSaving] = useState(false);
  const [reloadVersion, setReloadVersion] = useState(0);
  const playlistReadVersion = useRef(0);
  const showSavingNotice = useDelayedLoading(isOpen && saving);

  useEffect(() => {
    if (!showSavingNotice) return;
    const notice = addToast(t("podcast:playlists.adding"), "info");
    return () => dismissToast(notice);
  }, [addToast, dismissToast, showSavingNotice, t]);

  useEffect(() => {
    let cancelled = false;
    const version = playlistReadVersion.current;
    const isCurrent = () =>
      !cancelled && version === playlistReadVersion.current;
    if (!isOpen) {
      setNewPlaylistName("");
      setPlaylistLoadFailure(null);
      return;
    }
    void getPlaylists()
      .then((data) => {
        if (!isCurrent()) return;
        setPlaylists(data);
        clearPlaylistLoadFailure();
      })
      .catch((error: unknown) => {
        if (!isCurrent()) return;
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
        setPlaylistLoadFailure(feedback.messageDescriptor);
      });
    return () => {
      cancelled = true;
    };
  }, [clearPlaylistLoadFailure, isOpen, reloadVersion]);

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
    if (episodeId == null || saving) return;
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
      const updated = await addEpisodeToPlaylist(
        playlist.id,
        episodeId,
        episode,
        feed,
      );
      playlistReadVersion.current++;
      setPlaylists((previous) =>
        previous.map((item) => (item.id === updated.id ? updated : item)),
      );
      addToast(
        t("podcast:playlists.addedTo", { name: updated.name }),
        "success",
      );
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
    if (!normalizedName || episodeId == null || saving) return;
    setSaving(true);
    try {
      let playlist: PodcastPlaylist;
      try {
        playlist = await createPlaylist(normalizedName);
      } catch (error: unknown) {
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "podcast:playlists.notCreatedTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:playlists.createAndAddFailedMessage",
            ),
          },
          { operation: "podcast.playlist.create" },
        );
        addToast(feedback.message, "error");
        return;
      }

      // A list read started before creation must not erase a confirmed playlist.
      playlistReadVersion.current++;
      setNewPlaylistName("");
      setPlaylists((previous) => [
        playlist,
        ...previous.filter((item) => item.id !== playlist.id),
      ]);
      const createdToast = addToast(t("podcast:playlists.created"), "success");

      let added = false;
      try {
        const updated = await addEpisodeToPlaylist(
          playlist.id,
          episodeId,
          episode,
          feed,
        );
        setPlaylists((previous) =>
          previous.map((item) => (item.id === updated.id ? updated : item)),
        );
        added = true;
        dismissToast(createdToast);
        addToast(
          t("podcast:playlists.addedTo", { name: updated.name }),
          "success",
        );
      } catch (error: unknown) {
        reportWebActionFailure(error, {
          operation: "podcast.playlist.episode.add_after_create",
        });
        // A lost or ambiguous response does not prove the write failed.
        const rejected =
          error instanceof ApiError &&
          error.isClientError() &&
          error.status !== 408;
        dismissToast(createdToast);
        addToast(
          t(
            rejected
              ? "podcast:playlists.addAfterCreateFailedNotice"
              : "podcast:playlists.addAfterCreateUnknownNotice",
          ),
          rejected ? "error" : "warning",
        );
      }

      if (added) {
        onClose();
        return;
      }
      try {
        setPlaylists(await getPlaylists());
      } catch (error: unknown) {
        reportWebActionFailure(error, {
          operation: "podcast.playlists.refresh_after_create_and_add",
          severity: "warning",
        });
      }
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
      notice={
        playlistLoadFailure && (
          <div ref={playlistNoticeRef} className="contents">
            <ToastNotice
              message={formatMessage(playlistLoadFailure)}
              type="error"
              onDismiss={clearPlaylistLoadFailure}
              action={{
                kind: "retry",
                label: t("common:actions.retry"),
                disabled: saving,
                onClick: () => {
                  clearPlaylistLoadFailure();
                  setReloadVersion((version) => version + 1);
                },
              }}
            />
          </div>
        )
      }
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
            disabled={saving}
            onChange={(e) => setNewPlaylistName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                void handleCreateAndAdd();
              }
            }}
          />
        </div>
        {playlists.length > 0 ? (
          <div className="space-y-2">
            <p className="text-xs uppercase tracking-wider text-text-muted">
              {t("podcast:playlists.existing")}
            </p>
            <div className="max-h-56 space-y-2 overflow-y-auto pe-1">
              {playlists.map((playlist) => {
                const already = isAlreadyInPlaylist(playlist);
                return (
                  <button
                    key={playlist.id}
                    disabled={saving}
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
          </div>
        ) : null}
      </div>
    </Dialog>
  );
}
