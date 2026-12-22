import { useEffect, useRef, useState } from "react";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  Check,
  ListMusic,
  Loader2,
  Pencil,
  Play,
  Trash2,
  X,
} from "lucide-react";

import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import { coverOverlayActionMenuButtonClass } from "../../views/shared/coverActionStyles";
import { LibraryCoverMenu } from "../library/LibraryCoverMenu";
import PodcastArtworkImage from "./PodcastArtworkImage";
import { CoverRevealPlaceholder } from "../ui/CoverRevealPlaceholder";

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
  const rowRef = useRef<HTMLDivElement>(null);
  const suppressRowOpenRef = useRef(false);
  const [coverMenuOpen, setCoverMenuOpen] = useState(false);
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
    const onPointerDown = (event: PointerEvent) => {
      if (isOwnDeleteControl(event.target, rowRef.current)) return;
      if (
        event.target instanceof Element &&
        rowRef.current?.contains(event.target) &&
        !event.target.closest("[data-playlist-cover-menu]")
      ) {
        suppressRowOpenRef.current = true;
      }
      setIsConfirmingDelete(false);
    };
    const onFocusIn = (event: FocusEvent) => {
      if (!isOwnDeleteControl(event.target, rowRef.current)) {
        setIsConfirmingDelete(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setIsConfirmingDelete(false);
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      window.clearTimeout(timeout);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [isConfirmingDelete, isDeleting]);

  const deleteLabel = t(
    isDeleting
      ? "podcast:playlists.deleting"
      : isConfirmingDelete
        ? "podcast:actions.confirmDeletePlaylist"
        : "podcast:actions.deletePlaylist",
    { name: playlist.name, title: playlist.name },
  );
  const renameLabel = t("podcast:playlists.detail.rename", {
    name: playlist.name,
  });
  const renameTooltip = t("podcast:playlists.detail.renameShort");

  function startRename() {
    setIsConfirmingDelete(false);
    setRenameValue(playlist.name);
    setIsEditingName(true);
  }

  function cancelRename() {
    if (isSavingName) return;
    setRenameValue(playlist.name);
    setIsEditingName(false);
  }

  function handleDeleteClick() {
    if (!isConfirmingDelete) {
      setIsEditingName(false);
      setIsConfirmingDelete(true);
      return;
    }
    onDeletePlaylist(playlist);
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
      ref={rowRef}
      onPointerDownCapture={(event) => {
        suppressRowOpenRef.current =
          suppressRowOpenRef.current ||
          (isEditingName && !isPlaylistRowControl(event.target));
      }}
      onClickCapture={(event) => {
        if (!suppressRowOpenRef.current) return;
        suppressRowOpenRef.current = false;
        event.preventDefault();
        event.stopPropagation();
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
      className="group/row flex min-h-20 cursor-pointer items-center gap-3 bg-surface-canvas/50 px-2 py-2.5 transition-colors hover:bg-surface-cardHover/70 sm:gap-4 lg:relative lg:min-h-0 lg:flex-col lg:items-stretch lg:gap-0 lg:bg-transparent lg:px-0 lg:py-0 lg:hover:bg-transparent"
    >
      <div
        className={`group/cover relative h-14 w-16 shrink-0 bg-transparent transition-transform duration-300 group-hover/row:scale-105 lg:mx-auto lg:mt-3 lg:aspect-square lg:h-auto lg:w-[170px] lg:group-hover/row:scale-[1.02] lg:motion-reduce:transition-none ${
          coverCount > 1 ? "lg:mb-5" : "lg:mb-2"
        } ${canPlay ? "text-text-muted" : "text-text-disabled opacity-60"}`}
      >
        {/* Let fanned artwork reach each edge so tilted outlines don't create jagged seams. */}
        {backCover ? (
          <span
            data-playlist-cover-layer="back"
            className="absolute bottom-1 left-1 z-0 flex h-11 w-10 origin-bottom -rotate-12 overflow-hidden rounded-lg transition-transform duration-300 group-hover/row:-translate-x-1 group-hover/row:-rotate-[16deg] lg:bottom-0 lg:left-0 lg:h-full lg:w-full lg:translate-x-3 lg:rotate-[8deg] lg:rounded-xl lg:bg-gradient-to-br lg:from-surface-raised lg:to-action-primary-bg/20 lg:shadow-card lg:group-hover/row:translate-x-4 lg:group-hover/row:rotate-[12deg] lg:motion-reduce:transition-none"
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
            className={`absolute bottom-1 z-0 flex h-11 w-10 origin-bottom overflow-hidden rounded-lg transition-transform duration-300 lg:bottom-0 lg:left-0 lg:right-auto lg:h-full lg:w-full lg:rounded-xl lg:bg-gradient-to-br lg:from-surface-raised lg:to-action-primary-bg/20 lg:shadow-card lg:motion-reduce:transition-none ${
              coverCount === 2
                ? "left-2 -rotate-6 group-hover/row:-translate-x-1 group-hover/row:-rotate-12 lg:translate-x-1 lg:rotate-[5deg] lg:group-hover/row:translate-x-2 lg:group-hover/row:rotate-[8deg]"
                : "right-1 rotate-12 group-hover/row:translate-x-1 group-hover/row:rotate-[16deg] lg:translate-x-0 lg:rotate-0 lg:group-hover/row:translate-x-0 lg:group-hover/row:rotate-0"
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
        {/* Do not transition the unrotated loading placeholder into the fanned cover. */}
        {frontCover ? (
          <span
            key="artwork"
            data-playlist-cover-layer="front"
            className={`absolute bottom-1 z-10 flex h-11 w-10 items-center justify-center overflow-hidden rounded-lg shadow-sm transition-transform duration-300 group-hover/row:-translate-y-0.5 group-hover/row:scale-105 group-hover/row:text-text-primary lg:bottom-0 lg:left-0 lg:right-auto lg:h-full lg:w-full lg:origin-bottom lg:overflow-hidden lg:rounded-xl lg:bg-gradient-to-br lg:from-surface-raised lg:to-action-primary-bg/20 lg:shadow-card lg:group-hover/row:-translate-y-1 lg:group-hover/row:scale-[1.02] lg:motion-reduce:transition-none ${
              coverCount === 1
                ? "left-1/2 -translate-x-1/2 border border-border-default lg:translate-x-0"
                : coverCount === 2
                  ? "right-2 origin-bottom rotate-6 group-hover/row:translate-x-1 group-hover/row:rotate-12 lg:-translate-x-1 lg:-rotate-[5deg] lg:group-hover/row:-translate-x-2 lg:group-hover/row:-rotate-[8deg]"
                  : "left-3 lg:-translate-x-2 lg:-rotate-[8deg] lg:group-hover/row:-translate-x-3 lg:group-hover/row:-rotate-[12deg]"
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
              className={`absolute inset-0 flex items-center justify-center transition-colors duration-300 lg:hidden ${
                isPlaying
                  ? "bg-surface-inverse/35 text-text-inverse"
                  : "bg-surface-inverse/0 text-transparent group-hover/row:bg-surface-inverse/35 group-hover/row:text-text-inverse group-focus-visible/cover:bg-surface-inverse/35 group-focus-visible/cover:text-text-inverse"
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
          <span
            key="placeholder"
            className="absolute inset-0 flex items-center justify-center text-text-muted transition-colors group-hover/row:text-text-primary lg:overflow-hidden lg:rounded-xl lg:border lg:border-border-default lg:bg-gradient-to-br lg:from-action-primary-bg/20 lg:via-surface-card lg:to-status-info-fg/20 lg:shadow-card"
          >
            <span className="lg:hidden">
              {isPlaying ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Play className="h-4 w-4" />
              )}
            </span>
            <ListMusic aria-hidden="true" className="hidden h-9 w-9 lg:block" />
          </span>
        )}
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
          className="absolute inset-0 z-20 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/40 disabled:cursor-not-allowed lg:hidden"
        />
        <button
          type="button"
          aria-label={playlist.name}
          title={t("podcast:playlists.open", { name: playlist.name })}
          onClick={() => {
            setIsConfirmingDelete(false);
            onOpenPlaylist(playlist);
          }}
          className="absolute inset-0 z-20 hidden rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/40 lg:block"
        />
        <button
          type="button"
          aria-label={t("podcast:playlists.playFromTop", {
            name: playlist.name,
          })}
          title={t("podcast:playlists.detail.playFromTopShort")}
          disabled={!canPlay || isPlaybackDisabled}
          onClick={() => {
            setIsConfirmingDelete(false);
            setIsEditingName(false);
            onPlayFromTop(playlist);
          }}
          className={`absolute -end-3 bottom-3 z-30 hidden focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/40 lg:flex ${coverOverlayActionMenuButtonClass}`}
        >
          {isPlaying ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : (
            <Play className="ms-0.5 h-4 w-4 fill-current" />
          )}
        </button>
        {!isEditingName ? (
          <div
            data-playlist-cover-menu
            className="hidden lg:block"
            onClick={(event) => event.stopPropagation()}
          >
            <LibraryCoverMenu
              label={t("sources:library.bookOverlay.options", {
                title: playlist.name,
              })}
              control={{
                expanded: coverMenuOpen,
                setExpanded: (open) => {
                  setCoverMenuOpen(open);
                  if (!open) setIsConfirmingDelete(false);
                },
              }}
              actions={[
                {
                  id: "rename",
                  label: renameLabel,
                  tooltip: renameTooltip,
                  icon: <Pencil className="size-4" aria-hidden="true" />,
                  onSelect: startRename,
                },
                {
                  id: "delete-playlist",
                  label: deleteLabel,
                  busy: isDeleting,
                  destructive: true,
                  keepOpen: true,
                  icon: isDeleting ? (
                    <Loader2
                      className="size-4 animate-spin"
                      aria-hidden="true"
                    />
                  ) : isConfirmingDelete ? (
                    <Check className="size-4" aria-hidden="true" />
                  ) : (
                    <Trash2 className="size-4" aria-hidden="true" />
                  ),
                  onSelect: handleDeleteClick,
                },
              ]}
            />
          </div>
        ) : null}
      </div>

      <div className="flex min-w-0 flex-1 items-center gap-1.5 lg:mx-auto lg:w-[282px] lg:flex-none lg:items-center lg:justify-center lg:gap-0">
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
              className="min-w-0 max-w-full py-1 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-focus-ring/40 lg:max-w-[170px] lg:py-0 lg:text-center"
            >
              <span className="block min-w-0 truncate text-base font-semibold text-text-secondary transition-colors group-hover/row:text-text-primary lg:line-clamp-2 lg:whitespace-normal lg:text-sm lg:text-text-primary">
                {playlist.name}
              </span>
            </button>
            <button
              type="button"
              aria-label={renameLabel}
              title={renameTooltip}
              onClick={startRename}
              className="pointer-events-none flex h-8 w-8 shrink-0 items-center justify-center rounded-md text-text-muted opacity-0 transition-colors hover:text-action-primary-bg focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus-ring/50 group-hover/row:pointer-events-auto group-hover/row:opacity-100 group-focus-within/row:pointer-events-auto group-focus-within/row:opacity-100 lg:hidden"
            >
              <Pencil className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </>
        )}
      </div>

      <div className="flex min-w-16 flex-col items-end border-s border-border-subtle ps-4 sm:min-w-20 lg:mx-auto lg:mt-1 lg:w-[170px] lg:min-w-0 lg:flex-row lg:items-center lg:justify-center lg:gap-1.5 lg:border-0 lg:ps-0">
        <span className="font-mono text-lg font-semibold leading-none tabular-nums text-text-secondary lg:text-xs lg:font-medium">
          {episodeCount}
        </span>
        <span className="mt-1 text-[8px] font-mono uppercase tracking-[0.16em] text-text-muted lg:mt-0 lg:text-[10px] lg:tracking-wide">
          {t("podcast:playlists.episodeLabel", {
            count: episodeCount,
          })}
        </span>
      </div>

      <button
        type="button"
        data-playlist-delete-control="true"
        aria-label={deleteLabel}
        title={deleteLabel}
        disabled={isDeleting}
        onClick={handleDeleteClick}
        className={`flex h-9 w-9 shrink-0 items-center justify-center bg-transparent transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-focus-ring/50 disabled:cursor-wait lg:hidden ${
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

function isOwnDeleteControl(
  target: EventTarget | null,
  row: HTMLElement | null,
): boolean {
  return (
    target instanceof Element &&
    row?.contains(target) === true &&
    target.closest(
      '[data-playlist-delete-control], [data-cover-menu-action="delete-playlist"]',
    ) !== null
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
    <span className="cover-reveal-boundary absolute inset-0">
      <PodcastArtworkImage
        src={src}
        alt=""
        draggable={false}
        referrerPolicy="no-referrer"
        onError={onError}
        className="h-full w-full object-cover transition-transform duration-500 group-hover/row:scale-110 lg:group-hover/row:scale-105 lg:motion-reduce:transition-none"
      />
      <CoverRevealPlaceholder />
    </span>
  );
}
