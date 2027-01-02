/**
 * PlayerBar - Persistent footer player for podcast playback.
 * Enhanced with playback speed control and improved styling.
 */

import type { PodcastRecentTranscription } from "@noquitlingo/shared";
import {
  useSeekTapSequence,
  type SeekTapDirection,
} from "@noquitlingo/shared/seek-tap-sequence";
import { PodcastRecentClipPanel } from "./PodcastRecentClipPanel";
import {
  NarrowAudioPlayer,
  type NarrowAudioPlayerView,
} from "../audio/NarrowAudioPlayer";
import {
  usePodcast,
  usePodcastPlaybackProgress,
  type PlaybackQueueItem,
} from "../../context/PodcastContext";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { usePlayerNoticeClearance } from "../../hooks/usePlayerNoticeClearance";
import { useLocation } from "react-router-dom";
import { X, Loader2, Captions, AudioLines } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { message as describeMessage } from "@noquitlingo/i18n";
import { useI18n } from "@noquitlingo/i18n/react";
import {
  shouldRenderPlayerBar,
  shouldReservePlayerNoticeClearance,
} from "./playerBarVisibility";
import {
  resolveListCoverImageUrl,
  resolvePodcastEpisodeListCover,
} from "../../utils/coverResource";
import { getAdjacentPlayerPlaybackRate } from "../../utils/playbackRate";
import * as podcastApi from "../../api/podcast";
import type {
  PodcastCurrentListItem,
  PodcastCurrentListResponse,
  PodcastPlaybackContext,
} from "../../api/podcast";
import { getCurrentPodcastListItems } from "./playerBarCurrentList";
import type { PodcastPlaybackRecoveryPhase } from "../../context/podcast/playbackRecovery";
import { resolveWebActionFailure } from "../../utils/actionFailureReporting";
import { webAudioOwnership } from "../../services/WebAudioOwnership";
import {
  AudioPlayerListButton,
  DesktopAudioPlayerBar,
  DesktopAudioPlayerIdentity,
  DesktopAudioPlaybackControls,
  DesktopAudioSpeedControl,
} from "./DesktopAudioPlayerControls";

function formatTime(seconds: number) {
  if (!seconds || !isFinite(seconds)) return "0:00";
  const hours = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = Math.floor(seconds % 60);
  if (hours > 0) {
    return `${hours}:${mins.toString().padStart(2, "0")}:${secs.toString().padStart(2, "0")}`;
  }
  return `${mins}:${secs.toString().padStart(2, "0")}`;
}

const SPEED_MIN = 0.5;
const SPEED_MAX = 2;
const SPEED_STEP = 0.1;
const SPEED_OPTIONS = [SPEED_MIN, 0.75, 1, 1.25, 1.5, 1.75, SPEED_MAX];

type PlaybackRateStepDirection = -1 | 1;

function normalizePlaybackRate(rate: number): number {
  const safeRate = Number.isFinite(rate) ? rate : 1;
  return Math.max(
    SPEED_MIN,
    Math.min(SPEED_MAX, Math.round(safeRate * 100) / 100),
  );
}

function formatPlaybackRateLabel(rate: number): string {
  const normalizedRate = normalizePlaybackRate(rate);
  const fractionDigits = Number.isInteger(normalizedRate * 10) ? 1 : 2;
  return `${normalizedRate.toFixed(fractionDigits)}x`;
}

function getSteppedPlaybackRate(
  rate: number,
  direction: PlaybackRateStepDirection,
): number {
  const normalizedRate = normalizePlaybackRate(rate);
  const nextStep =
    direction === 1
      ? Math.ceil((normalizedRate + 0.001) / SPEED_STEP) * SPEED_STEP
      : Math.floor((normalizedRate - 0.001) / SPEED_STEP) * SPEED_STEP;
  return normalizePlaybackRate(nextStep);
}

const DESKTOP_SPEED_HOTKEY_FEEDBACK_MS = 2000;
const PODCAST_BASE_SEEK_SECONDS = 5;

const loadDefaultCurrentList = () => podcastApi.getCurrentPodcastList(25);
const PLAYER_BAR_SPACE_HOTKEY_BLOCKING_SELECTOR =
  "input, textarea, select, button, a[href], summary, [contenteditable], [role='button'], [role='link'], [role='slider'], [role='textbox'], [role='combobox'], [role='menuitem'], [role='option'], [tabindex]:not([tabindex='-1'])";
const PLAYER_BAR_SEEK_HOTKEY_BLOCKING_SELECTOR =
  "[data-player-title-scroll], input, textarea, select, audio, video, [contenteditable]:not([contenteditable='false']), [role='slider'], [role='textbox'], [role='combobox'], [role='menu'], [role='menuitem'], [role='listbox'], [role='option'], [role='tree'], [role='grid'], [role='application']";
const PLAYER_BAR_CHARACTER_HOTKEY_BLOCKING_SELECTOR =
  "input, textarea, select, [contenteditable]:not([contenteditable='false'])";

function blocksPlayerBarSpaceHotkey(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return Boolean(target.closest(PLAYER_BAR_SPACE_HOTKEY_BLOCKING_SELECTOR));
}

function blocksPlayerBarSeekHotkey(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return Boolean(target.closest(PLAYER_BAR_SEEK_HOTKEY_BLOCKING_SELECTOR));
}

function blocksPlayerBarCharacterHotkey(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target instanceof HTMLElement && target.isContentEditable) return true;
  return Boolean(target.closest(PLAYER_BAR_CHARACTER_HOTKEY_BLOCKING_SELECTOR));
}

type PlayerBarEpisode = {
  id: number;
  title: string;
  audio_url: string;
  image_url?: string | null;
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
    version?: string | null;
  } | null;
};

type PlayerBarFeed = {
  id: number;
  title: string;
  image_url?: string | null;
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
    version?: string | null;
  } | null;
};

export type PlayerBarLiveCaptions = {
  status: string;
  partialText: string;
  recentSegments: string[];
  error?: string;
  isAvailable: boolean;
  requiresDownload?: boolean;
};

export interface PlayerBarSurfaceProps {
  pathname: string;
  lesson?: boolean;
  currentEpisode: PlayerBarEpisode | null;
  currentFeed: PlayerBarFeed | null;
  isPlaying: boolean;
  isLoading: boolean;
  playbackPhase: PodcastPlaybackRecoveryPhase;
  playbackFailureCode?: string | null;
  currentTime: number;
  duration: number;
  playbackRate: number;
  liveCaptions: PlayerBarLiveCaptions;
  recentTranscription?: PodcastRecentTranscription & { close?: () => void };
  togglePlayPause: () => void;
  skip: (seconds: number) => void;
  seek: (seconds: number) => void;
  stop: () => void | Promise<void>;
  setPlaybackRate: (rate: number) => void;
  playEpisode?: (
    episode: PodcastCurrentListItem["episode"],
    feed: PodcastCurrentListItem["feed"],
    startPosition?: number | null,
    queue?: null,
    playbackContext?: PodcastPlaybackContext,
  ) => void | Promise<void>;
  loadCurrentList?: () => Promise<PodcastCurrentListResponse>;
  startLiveCaptions: () => void | Promise<void>;
  stopLiveCaptions: () => void | Promise<void>;
  initialMobileHubOpen?: boolean;
  initialMobileHubView?: NarrowAudioPlayerView;
}

function LiveCaptionPanel({
  status,
  partialText,
  recentSegments,
  error,
  onStop,
}: {
  status: string;
  partialText: string;
  recentSegments: string[];
  error?: string;
  onStop: () => void;
}) {
  const { t } = useI18n();
  const statusLabel =
    status === "connecting" ||
    status === "listening" ||
    status === "paused" ||
    status === "unavailable" ||
    status === "error" ||
    status === "idle"
      ? t(`podcast:player.liveCaptions.statuses.${status}`)
      : t("podcast:player.liveCaptions.statuses.unavailable");
  const visible = Boolean(
    status !== "idle" || partialText || recentSegments.length || error,
  );
  if (!visible) return null;

  return (
    <div className="fixed bottom-[5.5rem] left-1/2 z-50 hidden min-h-[9.5rem] max-h-[calc(100dvh-7rem-var(--noquitlingo-titlebar-height,0px))] w-[min(44rem,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-2xl border border-border-default bg-surface-card/95 px-4 py-3 shadow-2xl backdrop-blur-xl lg:flex lg:flex-col">
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="text-[10px] font-mono uppercase tracking-[0.2em] text-action-primary-bg">
          {status === "synced"
            ? t("activity:details.liveCaptions.synced")
            : t("podcast:player.liveCaptions.status", {
                status: statusLabel,
              })}
        </span>
        <button
          type="button"
          onClick={onStop}
          className="text-[10px] font-mono uppercase text-text-muted hover:text-status-error-fg"
        >
          {t("podcast:player.liveCaptions.turnOff")}
        </button>
      </div>
      {error ? (
        <p role="alert" className="text-sm text-status-error-fg">
          {error}
        </p>
      ) : null}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain pe-1">
        <div className="flex min-h-full flex-col justify-end gap-1">
          {recentSegments.map((segment, index) => (
            <p
              key={`${segment}-${index}`}
              className={`whitespace-pre-wrap text-xs leading-5 ${
                index === recentSegments.length - 1
                  ? "text-text-muted"
                  : "text-text-muted/70"
              }`}
            >
              {segment}
            </p>
          ))}
          <p className="min-h-6 whitespace-pre-wrap text-base font-medium leading-7 text-text-primary">
            {partialText ||
              (!error ? t("podcast:player.liveCaptions.listening") : "")}
          </p>
        </div>
      </div>
    </div>
  );
}

function buildPlaybackContextFromCurrentList(
  list: PodcastCurrentListResponse,
): PodcastPlaybackContext {
  const sourceOrder = list.source_order ?? undefined;
  if (list.source_type === "playlist" && list.source_id) {
    return {
      mode: "playlist",
      playlistId: list.source_id,
      playlistName: list.source_name ?? undefined,
      sourceName: list.source_name ?? undefined,
      sourceOrder,
      orderMode: list.order_mode,
    };
  }

  if (list.source_type === "channel" && list.source_id) {
    return {
      mode: "channel",
      feedId: Number(list.source_id) || 0,
      feedTitle: list.source_name ?? undefined,
      sourceName: list.source_name ?? undefined,
      sourceOrder,
      orderMode: list.order_mode,
    };
  }

  return {
    mode: "single",
    sourceName: list.source_name ?? undefined,
    orderMode: list.order_mode,
  };
}

function buildLocalCurrentListFromPlaybackSnapshot({
  currentEpisode,
  currentFeed,
  playbackQueue,
  playbackQueueIndex,
  playbackContext,
  fallbackFeedTitle,
  fallbackPlaylistTitle,
}: {
  currentEpisode: PlayerBarEpisode;
  currentFeed: PlayerBarFeed | null;
  playbackQueue: PlaybackQueueItem[] | null;
  playbackQueueIndex: number;
  playbackContext: PodcastPlaybackContext;
  fallbackFeedTitle: string;
  fallbackPlaylistTitle: string;
}): PodcastCurrentListResponse {
  const fallbackFeed = currentFeed ?? { id: 0, title: fallbackFeedTitle };
  const queueItems = playbackQueue?.map((item) => ({
    episode: item.episode,
    feed: item.feed,
  }));
  const queueContainsCurrent = Boolean(
    queueItems?.some((item) => item.episode.id === currentEpisode.id),
  );
  const items = queueContainsCurrent
    ? (queueItems ?? [])
    : [{ episode: currentEpisode, feed: fallbackFeed }];
  const matchedQueueIndex =
    playbackQueueIndex >= 0 &&
    playbackQueueIndex < items.length &&
    items[playbackQueueIndex]?.episode.id === currentEpisode.id
      ? playbackQueueIndex
      : items.findIndex((item) => item.episode.id === currentEpisode.id);
  const currentItem =
    matchedQueueIndex >= 0
      ? items[matchedQueueIndex]
      : { episode: currentEpisode, feed: fallbackFeed };

  let sourceType: PodcastCurrentListResponse["source_type"] = "single";
  let sourceId: string | null = String(currentEpisode.id);
  let sourceName: string | null =
    playbackContext.mode === "single"
      ? (playbackContext.sourceName ?? fallbackFeed.title)
      : fallbackFeed.title;
  let sourceOrder: PodcastCurrentListResponse["source_order"] = null;

  if (playbackContext.mode === "playlist") {
    sourceType = "playlist";
    sourceId = playbackContext.playlistId;
    sourceName =
      playbackContext.sourceName ??
      playbackContext.playlistName ??
      fallbackPlaylistTitle;
    sourceOrder = playbackContext.sourceOrder ?? null;
  } else if (playbackContext.mode === "channel") {
    sourceType = "channel";
    sourceId = String(playbackContext.feedId);
    sourceName =
      playbackContext.sourceName ??
      playbackContext.feedTitle ??
      fallbackFeed.title;
    sourceOrder = playbackContext.sourceOrder ?? null;
  }

  return {
    source_type: sourceType,
    source_id: sourceId,
    source_name: sourceName,
    source_order: sourceOrder,
    order_mode: "ordered",
    current_episode_id: currentEpisode.id,
    current_episode: currentItem,
    upcoming: matchedQueueIndex >= 0 ? items.slice(matchedQueueIndex + 1) : [],
    items,
    is_complete: true,
  };
}

function CurrentPlayingBarsIcon() {
  return (
    <span
      className="flex h-4 w-4 flex-none items-end justify-center gap-0.5 rounded-full bg-action-primary-bg/10 py-1"
      aria-hidden="true"
    >
      <style>{`@keyframes podcast-current-list-bar{0%,100%{transform:scaleY(.45)}50%{transform:scaleY(1)}}`}</style>
      {[0, 1, 2].map((index) => (
        <span
          key={index}
          className="h-2.5 w-0.5 origin-bottom rounded-full bg-action-primary-bg"
          style={{
            animation: `podcast-current-list-bar ${760 + index * 90}ms ease-in-out infinite`,
            animationDelay: `${index * 120}ms`,
          }}
        />
      ))}
    </span>
  );
}

export function CurrentPodcastListPanel({
  className,
  sourceLabel,
  isLoading,
  error,
  items,
  currentEpisodeId,
  onClose,
  onRetry,
  onSelect,
}: {
  className: string;
  sourceLabel: string;
  isLoading: boolean;
  error: string | null;
  items: PodcastCurrentListItem[];
  currentEpisodeId: number;
  onClose: () => void;
  onRetry?: () => void;
  onSelect: (item: PodcastCurrentListItem) => void;
}) {
  const { t } = useI18n();
  return (
    <div
      className={className}
      role="dialog"
      aria-label={t("podcast:currentList.title")}
    >
      <div className="flex items-center justify-between border-b border-border-default/70 bg-surface-raised/70 px-3 py-2">
        <div className="min-w-0">
          <p className="text-[10px] font-bold uppercase tracking-wider text-action-primary-bg">
            {t("podcast:currentList.title")}
          </p>
          <p className="truncate text-[11px] text-text-muted">{sourceLabel}</p>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-full p-1 text-text-muted transition hover:bg-surface-cardHover hover:text-text-primary"
          aria-label={t("podcast:currentList.close")}
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </div>

      <div className="max-h-72 overflow-y-auto px-2 py-2">
        {isLoading ? (
          <div className="flex items-center gap-2 px-3 py-4 text-xs text-text-muted">
            <Loader2 className="h-4 w-4 animate-spin" />
            {t("podcast:currentList.loading")}
          </div>
        ) : error ? (
          <div role="alert" className="px-3 py-4 text-xs text-status-error-fg">
            <p>{error}</p>
            {onRetry ? (
              <button
                type="button"
                onClick={onRetry}
                className="mt-2 font-semibold underline underline-offset-2"
              >
                {t("common:actions.retry")}
              </button>
            ) : null}
          </div>
        ) : items.length > 0 ? (
          items.map((item) => {
            const isCurrent = item.episode.id === currentEpisodeId;
            return (
              <button
                key={item.episode.id}
                type="button"
                onClick={() => onSelect(item)}
                aria-current={isCurrent ? "true" : undefined}
                className={`flex w-full items-center gap-2 rounded-xl px-2 py-2 text-start transition ${
                  isCurrent
                    ? "bg-action-primary-bg/10"
                    : "hover:bg-surface-raisedHover"
                }`}
              >
                {isCurrent ? (
                  <CurrentPlayingBarsIcon />
                ) : (
                  <span className="flex h-4 w-4 flex-none items-center justify-center">
                    <span className="h-2 w-2 rounded-full bg-text-muted/40" />
                  </span>
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-xs font-semibold text-text-primary">
                    {item.episode.title}
                  </span>
                  <span className="block truncate text-[10px] text-text-muted">
                    {item.feed.title}
                  </span>
                </span>
              </button>
            );
          })
        ) : (
          <p className="px-3 py-4 text-xs text-text-muted">
            {t("podcast:currentList.emptyMessage")}
          </p>
        )}
      </div>
    </div>
  );
}

export default function PlayerBar() {
  const { pathname } = useLocation();
  const { t } = useI18n();
  const desktopRuntimeState = useOptionalDesktopRuntime();
  const {
    currentEpisode,
    currentFeed,
    currentPlaybackQueue,
    currentPlaybackQueueIndex,
    currentPlaybackContext,
    isPlaying,
    isLoading,
    playbackPhase,
    playbackFailureCode,
    playbackRate,
    togglePlayPause,
    skip,
    seek,
    stop,
    setPlaybackRate,
    playEpisode,
    liveCaptions,
    recentTranscription,
    startLiveCaptions,
    stopLiveCaptions,
  } = usePodcast();
  const { currentTime, duration } = usePodcastPlaybackProgress();
  const audioOwnership = useSyncExternalStore(
    webAudioOwnership.subscribe,
    webAudioOwnership.getSnapshot,
    webAudioOwnership.getSnapshot,
  );
  const localOnlyMode =
    desktopRuntimeState?.desktopRuntimeMode === "local-only";
  const loadLocalCurrentList = () => {
    if (!currentEpisode) {
      return Promise.reject(new Error("podcast_active_episode_missing"));
    }
    return Promise.resolve(
      buildLocalCurrentListFromPlaybackSnapshot({
        currentEpisode,
        currentFeed,
        playbackQueue: currentPlaybackQueue,
        playbackQueueIndex: currentPlaybackQueueIndex,
        playbackContext: currentPlaybackContext,
        fallbackFeedTitle: t("podcast:title"),
        fallbackPlaylistTitle: t("podcast:tabs.playlists"),
      }),
    );
  };

  const clearRecentTranscription = recentTranscription?.clear;
  useEffect(() => {
    if (audioOwnership.kind && audioOwnership.kind !== "podcast-normal")
      clearRecentTranscription?.();
  }, [audioOwnership.kind, clearRecentTranscription]);

  if (audioOwnership.kind && audioOwnership.kind !== "podcast-normal") {
    return null;
  }

  return (
    <PlayerBarSurface
      pathname={pathname}
      currentEpisode={currentEpisode}
      currentFeed={currentFeed}
      isPlaying={isPlaying}
      isLoading={isLoading}
      playbackPhase={playbackPhase}
      playbackFailureCode={playbackFailureCode}
      currentTime={currentTime}
      duration={duration}
      playbackRate={playbackRate}
      liveCaptions={liveCaptions}
      recentTranscription={recentTranscription}
      togglePlayPause={togglePlayPause}
      skip={skip}
      seek={seek}
      stop={stop}
      setPlaybackRate={setPlaybackRate}
      playEpisode={playEpisode}
      loadCurrentList={localOnlyMode ? loadLocalCurrentList : undefined}
      startLiveCaptions={startLiveCaptions}
      stopLiveCaptions={stopLiveCaptions}
    />
  );
}

export function PlayerBarSurface({
  pathname,
  lesson = false,
  currentEpisode,
  currentFeed,
  isPlaying,
  isLoading,
  playbackPhase,
  playbackFailureCode,
  currentTime,
  duration,
  playbackRate,
  liveCaptions,
  recentTranscription,
  togglePlayPause,
  skip,
  seek,
  stop,
  setPlaybackRate,
  playEpisode,
  loadCurrentList = loadDefaultCurrentList,
  startLiveCaptions,
  stopLiveCaptions,
  initialMobileHubOpen = false,
  initialMobileHubView = "menu",
}: PlayerBarSurfaceProps) {
  const { formatter, t } = useI18n();
  const [isDesktopSpeedExpanded, setIsDesktopSpeedExpanded] = useState(false);
  const [currentListPanel, setCurrentListPanel] = useState<
    "desktop" | "narrow" | null
  >(null);
  const [currentList, setCurrentList] =
    useState<PodcastCurrentListResponse | null>(null);
  const [isCurrentListLoading, setIsCurrentListLoading] = useState(false);
  const [currentListError, setCurrentListError] = useState<string | null>(null);
  const currentListSurface = useRef<typeof currentListPanel>(null);
  const currentListLoadSeqRef = useRef(0);
  const desktopSpeedHotkeyCollapseTimerRef = useRef<number | null>(null);

  const episode = currentEpisode;
  const isRecovering = playbackPhase === "recovering";
  const hasPlaybackFailed = playbackPhase === "failed";
  const insecureAudio =
    hasPlaybackFailed && playbackFailureCode === "insecure_audio_source";
  const playbackStatusText = insecureAudio
    ? t("podcast:audioSecurity.status")
    : isRecovering
      ? t("podcast:player.reconnecting")
      : hasPlaybackFailed
        ? t("podcast:player.interruptedRetry")
        : null;
  const playbackToggleLabel = t(
    insecureAudio
      ? "podcast:audioSecurity.title"
      : isRecovering
        ? "podcast:player.reconnectingAudio"
        : hasPlaybackFailed
          ? "podcast:player.retryPlaybackA11y"
          : isPlaying
            ? "podcast:player.pause"
            : "podcast:player.play",
  );
  const coverImage = resolvePodcastEpisodeListCover(
    episode,
    resolveListCoverImageUrl(currentFeed),
    currentFeed?.image_url,
  );
  const hasEpisode = Boolean(episode);
  const isUnifiedPlayerRoute = pathname.startsWith("/player/");
  const showMobileHub = pathname === "/nav" || pathname.startsWith("/podcast");
  const shouldShowPlayerBar = shouldRenderPlayerBar({
    pathname,
    hasEpisode,
    showMobileHub,
    isUnifiedPlayerRoute,
  });
  const clearRecentTranscription = recentTranscription?.clear;
  useEffect(() => {
    if (!shouldShowPlayerBar) clearRecentTranscription?.();
  }, [shouldShowPlayerBar, clearRecentTranscription]);
  const reservePlayerNoticeClearance = shouldReservePlayerNoticeClearance({
    hasEpisode,
    playerBarVisible: shouldShowPlayerBar,
  });
  const liveCaptionsActive =
    liveCaptions.status !== "idle" && liveCaptions.status !== "error";
  const showLiveCaptions =
    liveCaptionsActive ||
    liveCaptions.isAvailable ||
    liveCaptions.requiresDownload;
  const liveCaptionStatusLabel =
    liveCaptions.status === "connecting" ||
    liveCaptions.status === "listening" ||
    liveCaptions.status === "paused" ||
    liveCaptions.status === "unavailable" ||
    liveCaptions.status === "error" ||
    liveCaptions.status === "idle"
      ? t(`podcast:player.liveCaptions.statuses.${liveCaptions.status}`)
      : t("podcast:player.liveCaptions.statuses.unavailable");
  const liveCaptionButtonLabel = t(
    liveCaptionsActive
      ? "podcast:player.liveCaptions.turnOff"
      : "podcast:player.liveCaptions.label",
  );
  const liveCaptionButtonTitle = liveCaptions.isAvailable
    ? liveCaptionButtonLabel
    : t("podcast:player.liveCaptions.downloadFirst");
  const normalizedPlaybackRate = normalizePlaybackRate(playbackRate);
  const playbackRateLabel = formatPlaybackRateLabel(normalizedPlaybackRate);
  const canDecreasePlaybackRate = normalizedPlaybackRate > SPEED_MIN + 0.001;
  const canIncreasePlaybackRate = normalizedPlaybackRate < SPEED_MAX - 0.001;
  const showMobileLiveCaptions = Boolean(
    liveCaptions.status !== "idle" ||
    liveCaptions.partialText ||
    liveCaptions.recentSegments.length ||
    liveCaptions.error,
  );
  const latestMobileCaption =
    liveCaptions.recentSegments[liveCaptions.recentSegments.length - 1] || "";
  const {
    takeDelta,
    backwardSeconds: skipBackSeconds,
    forwardSeconds: skipForwardSeconds,
  } = useSeekTapSequence(episode?.id, PODCAST_BASE_SEEK_SECONDS);
  const skipBackLabel = t("podcast:player.skipBack", {
    time: formatter.formatDuration(skipBackSeconds, {
      maxUnits: 1,
      unitDisplay: "narrow",
    }),
  });
  const skipForwardLabel = t("podcast:player.skipForward", {
    time: formatter.formatDuration(skipForwardSeconds, {
      maxUnits: 1,
      unitDisplay: "narrow",
    }),
  });

  const clearDesktopSpeedHotkeyCollapseTimer = useCallback(() => {
    if (desktopSpeedHotkeyCollapseTimerRef.current === null) return;
    window.clearTimeout(desktopSpeedHotkeyCollapseTimerRef.current);
    desktopSpeedHotkeyCollapseTimerRef.current = null;
  }, []);

  const setDesktopSpeedExpandedManually = useCallback(
    (expanded: boolean) => {
      clearDesktopSpeedHotkeyCollapseTimer();
      setIsDesktopSpeedExpanded(expanded);
    },
    [clearDesktopSpeedHotkeyCollapseTimer],
  );

  const showDesktopSpeedHotkeyFeedback = useCallback(() => {
    clearDesktopSpeedHotkeyCollapseTimer();
    setIsDesktopSpeedExpanded(true);
    desktopSpeedHotkeyCollapseTimerRef.current = window.setTimeout(() => {
      desktopSpeedHotkeyCollapseTimerRef.current = null;
      setIsDesktopSpeedExpanded(false);
    }, DESKTOP_SPEED_HOTKEY_FEEDBACK_MS);
  }, [clearDesktopSpeedHotkeyCollapseTimer]);

  const triggerPodcastSeek = useCallback(
    (direction: SeekTapDirection) => skip(takeDelta(direction)),
    [skip, takeDelta],
  );

  const stepPlaybackRate = (direction: PlaybackRateStepDirection) => {
    clearDesktopSpeedHotkeyCollapseTimer();
    const nextRate = getSteppedPlaybackRate(normalizedPlaybackRate, direction);
    if (Math.abs(nextRate - normalizedPlaybackRate) < 0.001) return;
    setPlaybackRate(nextRate);
  };

  const toggleLiveCaptions = useCallback(() => {
    if (liveCaptionsActive) {
      void stopLiveCaptions();
    } else {
      void startLiveCaptions();
    }
  }, [liveCaptionsActive, startLiveCaptions, stopLiveCaptions]);

  const loadCurrentListForPanel = async ({
    openAfterLoad,
    showLoading,
  }: {
    openAfterLoad: boolean;
    showLoading: boolean;
  }) => {
    const requestSeq = currentListLoadSeqRef.current + 1;
    currentListLoadSeqRef.current = requestSeq;
    if (showLoading) {
      setIsCurrentListLoading(true);
    }
    setCurrentListError(null);
    try {
      const list = await loadCurrentList();
      if (currentListLoadSeqRef.current !== requestSeq) return;
      setCurrentList(list);
      if (openAfterLoad) {
        setCurrentListPanel(currentListSurface.current);
      }
    } catch (error: unknown) {
      if (currentListLoadSeqRef.current !== requestSeq) return;
      if (showLoading || !currentList) {
        const feedback = resolveWebActionFailure(
          error,
          {
            titleDescriptor: describeMessage(
              "podcast:currentList.unavailableTitle",
            ),
            messageDescriptor: describeMessage(
              "podcast:currentList.unavailableMessage",
            ),
          },
          { operation: "podcast.current_list.load" },
        );
        setCurrentListError(feedback.message);
      }
      if (openAfterLoad) {
        setCurrentListPanel(currentListSurface.current);
      }
    } finally {
      if (currentListLoadSeqRef.current === requestSeq) {
        setIsCurrentListLoading(false);
      }
    }
  };

  const closeCurrentList = useCallback(() => {
    currentListLoadSeqRef.current += 1;
    currentListSurface.current = null;
    setIsCurrentListLoading(false);
    setCurrentListPanel(null);
  }, []);

  const closeNarrowCurrentList = useCallback(() => {
    if (currentListSurface.current === "narrow") closeCurrentList();
  }, [closeCurrentList]);

  const handleOpenCurrentList = (surface: "desktop" | "narrow") => {
    if (currentListPanel === surface) {
      closeCurrentList();
      return;
    }
    currentListSurface.current = surface;
    setDesktopSpeedExpandedManually(false);
    if (currentList) {
      setCurrentListPanel(surface);
      void loadCurrentListForPanel({
        openAfterLoad: false,
        showLoading: false,
      });
      return;
    }
    if (isCurrentListLoading) {
      return;
    }
    void loadCurrentListForPanel({ openAfterLoad: true, showLoading: true });
  };

  const handleSelectCurrentListItem = async (item: PodcastCurrentListItem) => {
    if (!currentList || !playEpisode) return;
    if (item.episode.id === currentEpisode?.id) {
      closeCurrentList();
      return;
    }
    await playEpisode(
      item.episode,
      item.feed,
      null,
      null,
      buildPlaybackContextFromCurrentList(currentList),
    );
    closeCurrentList();
  };

  useEffect(
    () => clearDesktopSpeedHotkeyCollapseTimer,
    [clearDesktopSpeedHotkeyCollapseTimer],
  );

  useEffect(() => {
    setDesktopSpeedExpandedManually(false);
    closeNarrowCurrentList();
  }, [pathname, setDesktopSpeedExpandedManually, closeNarrowCurrentList]);

  useEffect(() => {
    if (!hasEpisode || !shouldShowPlayerBar) closeCurrentList();
  }, [hasEpisode, shouldShowPlayerBar, closeCurrentList]);

  useEffect(() => {
    if (!hasEpisode || !shouldShowPlayerBar) return;

    const handleKeyDown = (event: WindowEventMap["keydown"]) => {
      if (document.querySelector("[data-podcast-recent-clip-panel]")) return;
      const hasCommandModifier = event.altKey || event.ctrlKey || event.metaKey;
      const hasModifier = hasCommandModifier || event.shiftKey;
      const isBareSpace =
        (event.key === " " || event.code === "Space") && !hasModifier;
      const playbackRateDirection = !hasCommandModifier
        ? event.key === "+" || event.key === "="
          ? "increase"
          : event.key === "-" || event.key === "_"
            ? "decrease"
            : null
        : null;
      const isLiveCaptionsHotkey =
        !hasCommandModifier && event.key.toLowerCase() === "c";
      const seekDirection: SeekTapDirection | null =
        !hasModifier && event.key === "ArrowLeft"
          ? -1
          : !hasModifier && event.key === "ArrowRight"
            ? 1
            : null;
      if (event.defaultPrevented || event.isComposing) {
        return;
      }
      if (
        playbackRateDirection &&
        !blocksPlayerBarCharacterHotkey(event.target)
      ) {
        event.preventDefault();
        showDesktopSpeedHotkeyFeedback();
        const nextPlaybackRate = getAdjacentPlayerPlaybackRate(
          playbackRate,
          playbackRateDirection,
        );
        if (nextPlaybackRate !== playbackRate) {
          setPlaybackRate(nextPlaybackRate);
        }
        return;
      }
      if (
        isLiveCaptionsHotkey &&
        showLiveCaptions &&
        !blocksPlayerBarCharacterHotkey(event.target)
      ) {
        event.preventDefault();
        if (!event.repeat) {
          toggleLiveCaptions();
        }
        return;
      }
      if (isBareSpace && !blocksPlayerBarSpaceHotkey(event.target)) {
        event.preventDefault();
        if (!event.repeat) {
          togglePlayPause();
        }
        return;
      }
      if (seekDirection && !blocksPlayerBarSeekHotkey(event.target)) {
        event.preventDefault();
        triggerPodcastSeek(seekDirection);
      }
    };

    // Rebind after route changes so route-level shortcuts can claim arrows first.
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    hasEpisode,
    pathname,
    playbackRate,
    setPlaybackRate,
    shouldShowPlayerBar,
    showDesktopSpeedHotkeyFeedback,
    showLiveCaptions,
    toggleLiveCaptions,
    triggerPodcastSeek,
    togglePlayPause,
  ]);

  usePlayerNoticeClearance(reservePlayerNoticeClearance);

  if (!shouldShowPlayerBar) {
    return null;
  }

  const hasValidDuration = Number.isFinite(duration) && duration > 0;
  const safeCurrentTime =
    hasValidDuration && Number.isFinite(currentTime)
      ? Math.max(0, Math.min(currentTime, duration))
      : 0;
  const progress = {
    currentTime: safeCurrentTime,
    duration,
    formatTime,
    label: t("podcast:player.position"),
    valueText: t("podcast:player.positionValue", {
      current: formatTime(safeCurrentTime),
      total: formatTime(duration),
    }),
    onSeek: seek,
  };
  const transport = {
    isPlaying,
    isLoading,
    disabled: insecureAudio,
    retry: hasPlaybackFailed && !insecureAudio,
    keyboardShortcuts: true,
    toggleLabel: playbackToggleLabel,
    backLabel: skipBackLabel,
    forwardLabel: skipForwardLabel,
    onToggle: togglePlayPause,
    onBack: () => triggerPodcastSeek(-1),
    onForward: () => triggerPodcastSeek(1),
  };
  const listLabel = t("podcast:player.openList");
  const listTitle = t("podcast:currentList.title");
  const currentListItems = getCurrentPodcastListItems(currentList);
  const currentListSourceLabel = currentList?.source_name
    ? currentList.source_name
    : currentList?.source_type === "single"
      ? t("podcast:currentList.singleEpisode")
      : listTitle;

  return (
    <>
      {recentTranscription &&
      recentTranscription.state.status !== "idle" &&
      episode ? (
        <PodcastRecentClipPanel
          lesson={lesson}
          controller={recentTranscription}
          title={episode.title}
          onClose={recentTranscription.close}
        />
      ) : null}
      <LiveCaptionPanel
        status={liveCaptions.status}
        partialText={liveCaptions.partialText}
        recentSegments={liveCaptions.recentSegments}
        error={liveCaptions.error}
        onStop={() => void stopLiveCaptions()}
      />

      {episode ? (
        <DesktopAudioPlayerBar
          className="hidden lg:block"
          artworkKey={coverImage}
          playing={isPlaying && !isLoading && !playbackStatusText}
          currentTime={progress.currentTime}
          duration={progress.duration}
          formatTime={progress.formatTime}
          progressLabel={progress.label}
          progressValueText={progress.valueText}
          onSeek={progress.onSeek}
          leading={
            <DesktopAudioPlayerIdentity
              coverUrl={coverImage}
              isPlaying={isPlaying}
              title={episode.title}
              titleLabel={t("podcast:player.episodeTitleA11y")}
              testId="desktop-podcast-title"
              subtitle={playbackStatusText || currentFeed?.title}
              subtitleIsStatus={Boolean(playbackStatusText)}
            />
          }
          playback={
            <DesktopAudioPlaybackControls
              {...transport}
              onToggle={() => {
                setDesktopSpeedExpandedManually(false);
                togglePlayPause();
              }}
            />
          }
          trailing={
            <>
              <AudioPlayerListButton
                label={listLabel}
                title={listTitle}
                open={currentListPanel === "desktop"}
                onOpen={() => handleOpenCurrentList("desktop")}
              />

              <DesktopAudioSpeedControl
                expanded={isDesktopSpeedExpanded}
                rateLabel={playbackRateLabel}
                expandLabel={t("podcast:player.playbackSpeed", {
                  rate: playbackRateLabel,
                })}
                collapseLabel={t("podcast:player.collapseSpeed")}
                decreaseLabel={t("podcast:player.decreaseSpeed")}
                increaseLabel={t("podcast:player.increaseSpeed")}
                canDecrease={canDecreasePlaybackRate}
                canIncrease={canIncreasePlaybackRate}
                onExpand={() => setDesktopSpeedExpandedManually(true)}
                onCollapse={() => setDesktopSpeedExpandedManually(false)}
                onDecrease={() => stepPlaybackRate(-1)}
                onIncrease={() => stepPlaybackRate(1)}
              />

              {showLiveCaptions ? (
                <button
                  type="button"
                  onClick={toggleLiveCaptions}
                  className={`shrink-0 rounded-full p-2 transition-colors ${
                    liveCaptionsActive
                      ? "bg-action-primary-bg/10 text-action-primary-bg"
                      : "text-text-muted hover:bg-surface-raisedHover hover:text-text-primary"
                  }`}
                  title={liveCaptionButtonTitle}
                  aria-label={liveCaptionButtonLabel}
                  aria-pressed={liveCaptionsActive}
                >
                  <Captions className="h-5 w-5" />
                </button>
              ) : null}
              {recentTranscription?.available ? (
                <button
                  type="button"
                  onClick={() => void recentTranscription.transcribe()}
                  aria-label={t("player:recentTranscription.action")}
                  title={t("player:actions.clip")}
                  className="shrink-0 rounded-full p-2 text-text-muted hover:bg-surface-raisedHover hover:text-text-primary"
                >
                  <AudioLines className="h-5 w-5" />
                </button>
              ) : null}

              <div className="hidden w-28 shrink-0 text-right font-mono text-xs text-text-muted sm:block">
                <span className="text-action-primary-bg">
                  {formatTime(currentTime)}
                </span>
                <span className="mx-1">/</span>
                <span>{formatTime(duration)}</span>
              </div>

              <button
                onClick={stop}
                className="shrink-0 rounded-full p-2 text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-status-error-fg"
                title={t("podcast:player.close")}
              >
                <X className="w-5 h-5" />
              </button>
            </>
          }
        />
      ) : null}

      {currentListPanel === "desktop" && episode ? (
        <CurrentPodcastListPanel
          className="fixed bottom-[5.5rem] end-4 z-[60] hidden w-96 overflow-hidden rounded-2xl border border-border-default bg-surface-card/95 shadow-2xl shadow-action-primary-bg/20 backdrop-blur-xl lg:block"
          sourceLabel={currentListSourceLabel}
          isLoading={isCurrentListLoading}
          error={currentListError}
          items={currentListItems}
          currentEpisodeId={episode.id}
          onClose={closeCurrentList}
          onRetry={() =>
            void loadCurrentListForPanel({
              openAfterLoad: true,
              showLoading: true,
            })
          }
          onSelect={(item) => void handleSelectCurrentListItem(item)}
        />
      ) : null}

      {showMobileHub ? (
        <NarrowAudioPlayer
          key={pathname}
          initialOpen={initialMobileHubOpen}
          initialView={initialMobileHubView}
          onDismiss={closeNarrowCurrentList}
          track={
            episode
              ? {
                  title: episode.title,
                  coverUrl: coverImage,
                  statusText: playbackStatusText,
                  progress,
                  transport,
                  list: {
                    label: listLabel,
                    title: listTitle,
                    open: currentListPanel === "narrow",
                    onOpen: () => handleOpenCurrentList("narrow"),
                  },
                  speed: {
                    label: t("podcast:player.playbackSpeed", {
                      rate: playbackRate,
                    }),
                    rate: playbackRate,
                    options: SPEED_OPTIONS,
                    onChange: setPlaybackRate,
                  },
                  onStop: stop,
                }
              : null
          }
          actions={
            <>
              {showLiveCaptions ? (
                <button
                  type="button"
                  onClick={toggleLiveCaptions}
                  className={`rounded-md border px-1.5 py-1 font-mono text-[10px] transition-colors ${
                    liveCaptionsActive
                      ? "border-action-primary-bg/40 bg-action-primary-bg/10 text-action-primary-bg"
                      : "border-border-default bg-surface-raised text-text-primary"
                  }`}
                  title={liveCaptionButtonTitle}
                  aria-label={liveCaptionButtonLabel}
                  aria-pressed={liveCaptionsActive}
                >
                  {liveCaptionsActive
                    ? t("podcast:player.liveCaptions.off")
                    : t("podcast:player.liveCaptions.label")}
                </button>
              ) : null}
              {recentTranscription?.available ? (
                <button
                  type="button"
                  onClick={() => void recentTranscription.transcribe()}
                  aria-label={t("player:recentTranscription.action")}
                  title={t("player:actions.clip")}
                  className="rounded-full p-1.5 text-text-primary"
                >
                  <AudioLines className="h-4 w-4" />
                </button>
              ) : null}
            </>
          }
          footer={
            showMobileLiveCaptions ? (
              <div className="border-t border-border-default/70 px-3 py-2">
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-mono text-[9px] uppercase tracking-[0.16em] text-action-primary-bg">
                    {liveCaptions.status === "synced"
                      ? t("activity:details.liveCaptions.synced")
                      : t("podcast:player.liveCaptions.status", {
                          status: liveCaptionStatusLabel,
                        })}
                  </span>
                </div>
                {liveCaptions.error ? (
                  <p role="alert" className="text-xs text-status-error-fg">
                    {liveCaptions.error}
                  </p>
                ) : null}
                <div className="space-y-0.5">
                  {latestMobileCaption && liveCaptions.partialText ? (
                    <p className="line-clamp-1 whitespace-pre-wrap text-[11px] leading-4 text-text-muted">
                      {latestMobileCaption}
                    </p>
                  ) : null}
                  <p className="line-clamp-2 whitespace-pre-wrap text-xs leading-5 text-text-primary">
                    {liveCaptions.partialText ||
                      latestMobileCaption ||
                      (!liveCaptions.error
                        ? t("podcast:player.liveCaptions.listening")
                        : "")}
                  </p>
                </div>
              </div>
            ) : null
          }
          overlay={
            currentListPanel === "narrow" && episode ? (
              <CurrentPodcastListPanel
                className="absolute inset-x-0 bottom-full z-30 mb-2 overflow-hidden rounded-2xl border border-border-default bg-surface-card/95 shadow-2xl shadow-action-primary-bg/20 backdrop-blur-xl"
                sourceLabel={currentListSourceLabel}
                isLoading={isCurrentListLoading}
                error={currentListError}
                items={currentListItems}
                currentEpisodeId={episode.id}
                onClose={closeCurrentList}
                onRetry={() =>
                  void loadCurrentListForPanel({
                    openAfterLoad: true,
                    showLoading: true,
                  })
                }
                onSelect={(item) => void handleSelectCurrentListItem(item)}
              />
            ) : null
          }
        />
      ) : null}
    </>
  );
}
