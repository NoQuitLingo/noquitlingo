import { useEffect, useRef, useState } from "react";
import { useI18n } from "@lumoralingo/i18n/react";
import { Check, Loader2, Pencil, Play, X } from "lucide-react";

import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import PodcastArtworkImage from "./PodcastArtworkImage";

interface PodcastPlaylistRailRowProps {
  coverImageUrls?: string[];
  isDeleting: boolean;
  isPlaybackDisabled: boolean;
  isPlaying: boolean;
  onDeletePlaylist: (playlist: PodcastPlaylist) => void;
  onOpenPlaylist: (playlist: PodcastPlaylist) => void;
  onPlayFromTop: (playlist: PodcastPlaylist) => void;
  onRenamePlaylist: (playlist: PodcastPlaylist, name: string) => Promise<void>;
  playlist: PodcastPlaylist;
}

export default function PodcastPlaylistRailRow({
  coverImageUrls = [],
  isDeleting,
  isPlaybackDisabled,
  isPlaying,
  onDeletePlaylist,
  onOpenPlaylist,
  onPlayFromTop,
  onRenamePlaylist,
  playlist,
}: PodcastPlaylistRailRowProps) {
  const { t } = useI18n();
  const suppressRowOpenRef = useRef(false);
  const [isConfirmingDelete, setIsConfirmingDelete] = useState(false);
  const [isEditingName, setIsEditingName] = useState(false);
  const [isSavingName, setIsSavingName] = useState(false);
  const [renameValue, setRenameValue] = useState(playlist.name);
  const [failedCoverUrls, setFailedCoverUrls] = useState<Set<string>>(
    () => new Set(),
  );
  const episodeCount = playlist.items.length;
  const canPlay = episodeCount > 0;
  const visibleCoverUrls = coverImageUrls
    .filter(
      (url, index) =>
        coverImageUrls.indexOf(url) === index && !failedCoverUrls.has(url),
    )
    .slice(0, 3);
  const [frontCover, middleCover, backCover] = visibleCoverUrls;
  const coverCount = visibleCoverUrls.length;

  useEffect(() => {
    if (!isConfirmingDelete || isDeleting) return;

    const timeout = window.setTimeout(() => setIsConfirmingDelete(false), 4000);
    return () => window.clearTimeout(timeout);
  }, [isConfirmingDelete, isDeleting]);

  const deleteLabel = t(
    isDeleting
      ? "podcast:playlists.deleting"
      : isConfirmingDelete
        ? "podcast:actions.confirmDeletePlaylist"
        : "podcast:actions.deletePlaylist",
    { name: playlist.name, title: playlist.name },
  );

  function cancelRename() {
    if (isSavingName) return;
    setRenameValue(playlist.name);
    setIsEditingName(false);
  }

  async function submitRename() {
    const name = renameValue.trim();
    if (!name || isSavingName) return;
    if (name === playlist.name) {
      setIsEditingName(false);
      return;
    }

    try {
      setIsSavingName(true);
      await onRenamePlaylist(playlist, name);
      setIsEditingName(false);
    } catch {
      // The parent reports the persistence error; keep the input open to retry.
    } finally {
      setIsSavingName(false);
    }
  }

  return (
    <div
      onPointerDownCapture={(event) => {
        suppressRowOpenRef.current =
          isEditingName && !isPlaylistRowControl(event.target);
      }}
      onClick={(event) => {
        if (isPlaylistRowControl(event.target)) return;
        if (suppressRowOpenRef.current) {
          suppressRowOpenRef.current = false;
          return;
        }
        setIsConfirmingDelete(false);
        onOpenPlaylist(playlist);
      }}
      className="group/row flex min-h-20 cursor-pointer items-center gap-3 bg-surface-canvas/50 px-2 py-2.5 transition-colors hover:bg-surface-cardHover/70 sm:gap-4"
    >
      <button
        type="button"
        aria-label={t(
          canPlay
            ? "podcast:playlists.playFromTop"
            : "podcast:playlists.noEpisodes",
          { name: playlist.name },
        )}
        title={t(
          canPlay
            ? "podcast:playlists.detail.playFromTopShort"
            : "podcast:playlists.detail.noEpisodesToPlay",
        )}
        disabled={!canPlay || isPlaybackDisabled}
        onClick={() => {
          setIsConfirmingDelete(false);
          setIsEditingName(false);
          onPlayFromTop(playlist);
        }}
        className={`relative h-14 w-16 shrink-0 bg-transparent transition-transform duration-300 group-hover/row:scale-105 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/40 disabled:cursor-not-allowed ${
          canPlay ? "text-text-muted" : "text-text-disabled opacity-60"
        }`}
      >
        {backCover ? (
          <span
            data-playlist-cover-layer="back"
            className="absolute bottom-1 left-1 z-0 flex h-11 w-10 origin-bottom -rotate-12 overflow-hidden rounded-lg border border-border-subtle transition-transform duration-300 group-hover/row:-translate-x-1 group-hover/row:-rotate-[16deg]"
          >
            <FanCoverImage
              src={backCover}
              onError={() =>
                setFailedCoverUrls((current) => new Set(current).add(backCover))
              }
            />
          </span>
        ) : null}
        {middleCover ? (
          <span
            data-playlist-cover-layer="middle"
            className={`absolute bottom-1 z-0 flex h-11 w-10 origin-bottom overflow-hidden rounded-lg border border-border-default transition-transform duration-300 ${
              coverCount === 2
                ? "left-2 -rotate-6 group-hover/row:-translate-x-1 group-hover/row:-rotate-12"
                : "right-1 rotate-12 group-hover/row:translate-x-1 group-hover/row:rotate-[16deg]"
            }`}
          >
            <FanCoverImage
              src={middleCover}
              onError={() =>
                setFailedCoverUrls((current) =>
                  new Set(current).add(middleCover),
                )
              }
            />
          </span>
        ) : null}
        {frontCover ? (
          <span
            data-playlist-cover-layer="front"
            className={`absolute bottom-1 z-10 flex h-11 w-10 items-center justify-center overflow-hidden rounded-lg border border-border-default shadow-sm transition-transform duration-300 group-hover/row:-translate-y-0.5 group-hover/row:scale-105 group-hover/row:text-text-primary ${
              coverCount === 1
                ? "left-1/2 -translate-x-1/2"
                : coverCount === 2
                  ? "right-2 origin-bottom rotate-6 group-hover/row:translate-x-1 group-hover/row:rotate-12"
                  : "left-3"
            }`}
          >
            <FanCoverImage
              src={frontCover}
              onError={() =>
                setFailedCoverUrls((current) =>
                  new Set(current).add(frontCover),
                )
              }
            />
            <span
              className={`absolute inset-0 flex items-center justify-center transition-colors duration-300 ${
                isPlaying
                  ? "bg-surface-inverse/35 text-text-inverse"
                  : "bg-surface-inverse/0 text-transparent group-hover/row:bg-surface-inverse/35 group-hover/row:text-text-inverse"
              }`}
            >
              {isPlaying ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Play className="h-4 w-4" />
              )}
            </span>
          </span>
        ) : (
          <span className="absolute inset-0 flex items-center justify-center text-text-muted transition-colors group-hover/row:text-text-primary">
            {isPlaying ? (
              <Loader2 className="h-4 w-4 animate-spin" />
            ) : (
              <Play className="h-4 w-4" />
            )}
          </span>
        )}
      </button>

      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {isEditingName ? (
          <form
            className="flex min-w-0 w-full max-w-md items-center gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              void submitRename();
            }}
            onBlur={(event) => {
              if (
                event.relatedTarget instanceof Node &&
                event.currentTarget.contains(event.relatedTarget)
              ) {
                return;
              }
              cancelRename();
            }}
          >
            <input
              autoFocus
              aria-label={t("podcast:playlists.detail.nameFor", {
                name: playlist.name,
              })}
              value={renameValue}
              disabled={isSavingName}
              onFocus={(event) => event.currentTarget.select()}
              onChange={(event) => setRenameValue(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Escape") {
                  event.preventDefault();
                  cancelRename();
                }
              }}
              className="h-9 min-w-0 flex-1 rounded-md border border-border-default bg-surface-card px-2 text-base font-semibold text-text-primary outline-none transition-colors focus:border-action-primary-bg disabled:cursor-wait"
            />
            <button
              type="submit"
              aria-label={t(
                isSavingName
                  ? "podcast:playlists.detail.renaming"
                  : "podcast:playlists.detail.confirmRename",
                { name: playlist.name },
              )}
              title={t("podcast:playlists.detail.confirmRenameShort")}
              disabled={!renameValue.trim() || isSavingName}
              className="flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-action-primary-bg transition-colors hover:bg-action-primary-bg/10 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus-ring/50 disabled:cursor-wait disabled:opacity-50"
            >
              {isSavingName ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Check className="h-4 w-4" />
              )}
            </button>
          </form>
        ) : (
          <>
            <button
              type="button"
              aria-label={t("podcast:playlists.open", {
                name: playlist.name,
              })}
              onClick={() => {
                setIsConfirmingDelete(false);
                onOpenPlaylist(playlist);
              }}
              className="min-w-0 max-w-full py-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/40"
            >
              <span className="block min-w-0 truncate text-base font-semibold text-text-secondary transition-colors group-hover/row:text-text-primary">
                {playlist.name}
              </span>
            </button>
            <button
              type="button"
              aria-label={t("podcast:playlists.detail.rename", {
                name: playlist.name,
              })}
              title={t("podcast:playlists.detail.renameShort")}
              onClick={() => {
                setIsConfirmingDelete(false);
                setRenameValue(playlist.name);
                setIsEditingName(true);
              }}
              className="pointer-events-none flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-muted opacity-0 transition-colors hover:bg-surface-raisedHover hover:text-text-primary focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus-ring/50 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100"
            >
              <Pencil className="h-3.5 w-3.5" />
            </button>
          </>
        )}
      </div>

      <div className="flex min-w-16 flex-col items-end border-s border-border-subtle ps-4 sm:min-w-20">
        <span className="font-mono text-lg font-semibold leading-none tabular-nums text-text-secondary">
          {episodeCount}
        </span>
        <span className="mt-1 text-[8px] font-mono uppercase tracking-[0.16em] text-text-muted">
          {t("podcast:playlists.episodeLabel", {
            count: episodeCount,
          })}
        </span>
      </div>

      <button
        type="button"
        aria-label={deleteLabel}
        title={deleteLabel}
        disabled={isDeleting}
        onClick={() => {
          if (!isConfirmingDelete) {
            setIsEditingName(false);
            setIsConfirmingDelete(true);
            return;
          }
          onDeletePlaylist(playlist);
        }}
        className={`flex h-9 w-9 shrink-0 items-center justify-center bg-transparent transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus-ring/50 disabled:cursor-wait ${
          isConfirmingDelete || isDeleting
            ? "text-status-error-fg"
            : "text-text-muted hover:text-status-error-fg"
        }`}
      >
        {isDeleting ? (
          <Loader2 className="h-4 w-4 animate-spin" />
        ) : isConfirmingDelete ? (
          <Check className="h-4 w-4" />
        ) : (
          <X className="h-4 w-4" />
        )}
      </button>
    </div>
  );
}

function isPlaylistRowControl(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("button, input, select, textarea, a, form") !== null
  );
}

function FanCoverImage({ src, onError }: { src: string; onError: () => void }) {
  return (
    <PodcastArtworkImage
      src={src}
      alt=""
      draggable={false}
      referrerPolicy="no-referrer"
      onError={onError}
      className="h-full w-full object-cover transition-transform duration-500 group-hover/row:scale-110"
    />
  );
}
