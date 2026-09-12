/**
 * PlayerBar - Persistent footer player for podcast playback.
 * Enhanced with playback speed control and improved styling.
 */

import CachedImage from "../CachedImage";
import {
  usePodcast,
  usePodcastPlaybackProgress,
  type PlaybackQueueItem,
} from "../../context/PodcastContext";
import { useOptionalDesktopRuntime } from "../../context/DesktopRuntimeContext";
import { useLocation } from "react-router-dom";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  X,
  Loader2,
  Gauge,
  Captions,
  Minus,
  Plus,
  MessageCircle,
  ListMusic,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { CSSProperties, KeyboardEvent, MouseEvent } from "react";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import { BackChevronIcon, ForwardChevronIcon } from "../ui/DirectionalIcons";
import { isAuthRoutePath, shouldRenderPlayerBar } from "./playerBarVisibility";
import { resolveListCoverImageUrl } from "../../utils/coverResource";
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

type ProgressPreview = {
  percent: number;
  seconds: number;
};

function getProgressPreview(
  clientX: number,
  rect: Pick<DOMRect, "left" | "width">,
  duration: number,
): ProgressPreview | null {
  if (!Number.isFinite(duration) || duration <= 0 || rect.width <= 0) {
    return null;
  }

  const fraction = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  return {
    percent: fraction * 100,
    seconds: Math.min(duration, Math.round(fraction * duration)),
  };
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

type MobileHubView = "menu" | "player";
const HUB_ANIMATION_MS = 180;
const DESKTOP_SPEED_HOTKEY_FEEDBACK_MS = 2000;
const PODCAST_SEEK_SEQUENCE_RESET_MS = 1000;

type PodcastSeekDirection = "backward" | "forward";

type PodcastSeekSequence = {
  direction: PodcastSeekDirection;
  pressCount: number;
  lastTriggeredAtMs: number;
};

function getPodcastSeekSecondsForPressCount(pressCount: number): number {
  if (pressCount > 8) return 30;
  if (pressCount > 5) return 10;
  return 5;
}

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
};

export interface PlayerBarSurfaceProps {
  pathname: string;
  currentEpisode: PlayerBarEpisode | null;
  currentFeed: PlayerBarFeed | null;
  isPlaying: boolean;
  isLoading: boolean;
  playbackPhase: PodcastPlaybackRecoveryPhase;
  currentTime: number;
  duration: number;
  playbackRate: number;
  liveCaptions: PlayerBarLiveCaptions;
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
  initialMobileHubView?: MobileHubView;
}

type PodcastTitleMarqueeStyle = CSSProperties & {
  "--podcast-title-scroll-distance": string;
  "--podcast-title-scroll-duration": string;
};

function getPodcastTitleScrollDuration(distancePixels: number): number {
  const seconds = Math.max(8, Math.min(28, 6 + distancePixels / 14));
  return Math.round(seconds * 10) / 10;
}

function DesktopPodcastTitle({
  episodeTitle,
  subtitle,
  subtitleIsStatus,
}: {
  episodeTitle: string;
  subtitle?: string | null;
  subtitleIsStatus: boolean;
}) {
  const { t } = useI18n();
  const viewportRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLParagraphElement>(null);
  const [scrollDistance, setScrollDistance] = useState(0);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    const track = trackRef.current;
    if (!viewport || !track) return undefined;

    viewport.scrollLeft = 0;
    const measure = () => {
      const nextDistance = Math.max(
        0,
        Math.ceil(track.scrollWidth - viewport.clientWidth),
      );
      setScrollDistance((current) =>
        current === nextDistance ? current : nextDistance,
      );
    };

    measure();
    window.addEventListener("resize", measure);

    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    observer?.observe(viewport);
    observer?.observe(track);

    return () => {
      window.removeEventListener("resize", measure);
      observer?.disconnect();
    };
  }, [episodeTitle, subtitle]);

  const isOverflowing = scrollDistance > 1;
  const marqueeStyle: PodcastTitleMarqueeStyle | undefined = isOverflowing
    ? {
        "--podcast-title-scroll-distance": `-${scrollDistance}px`,
        "--podcast-title-scroll-duration": `${getPodcastTitleScrollDuration(scrollDistance)}s`,
      }
    : undefined;

  return (
    <div className="flex min-w-0 max-w-full flex-col justify-center">
      <div
        ref={viewportRef}
        data-testid="desktop-podcast-title"
        data-player-title-scroll
        data-overflowing={isOverflowing ? "true" : "false"}
        tabIndex={0}
        aria-label={t("podcast:player.episodeTitleA11y")}
        title={episodeTitle}
        className="no-scrollbar min-w-0 max-w-full overflow-x-auto overscroll-x-contain whitespace-nowrap focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-action-primary-bg"
      >
        <p
          ref={trackRef}
          data-testid="desktop-podcast-title-track"
          className={`w-max min-w-full whitespace-nowrap text-sm font-semibold text-text-primary drop-shadow-sm ${
            isOverflowing ? "podcast-title-marquee" : ""
          }`}
          style={marqueeStyle}
        >
          {episodeTitle}
        </p>
      </div>
      <p
        className="truncate text-xs text-text-muted transition-colors hover:text-action-primary-bg"
        role={subtitleIsStatus ? "status" : undefined}
        aria-live={subtitleIsStatus ? "polite" : undefined}
      >
        {subtitle}
      </p>
    </div>
  );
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
    <div className="fixed bottom-[5.5rem] left-1/2 z-50 hidden min-h-[9.5rem] max-h-[calc(100dvh-7rem-var(--lumoralingo-titlebar-height,0px))] w-[min(44rem,calc(100vw-2rem))] -translate-x-1/2 overflow-hidden rounded-2xl border border-border-default bg-surface-card/95 px-4 py-3 shadow-2xl backdrop-blur-xl lg:flex lg:flex-col">
      <div className="mb-2 flex items-center justify-between gap-3">
        <span className="text-[10px] font-mono uppercase tracking-[0.2em] text-action-primary-bg">
          {t("podcast:player.liveCaptions.status", {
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
        <p className="text-sm text-status-error-fg">
          {t("podcast:player.liveCaptions.stoppedMessage")}
        </p>
      ) : (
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
              {partialText || t("podcast:player.liveCaptions.listening")}
            </p>
          </div>
        </div>
      )}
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
          className="rounded-full p-1 text-text-muted transition hover:bg-surface-card hover:text-text-primary"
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
                    : "hover:bg-surface-raised"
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
    playbackRate,
    togglePlayPause,
    skip,
    seek,
    stop,
    setPlaybackRate,
    playEpisode,
    liveCaptions,
    startLiveCaptions,
    stopLiveCaptions,
  } = usePodcast();
  const { currentTime, duration } = usePodcastPlaybackProgress();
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

  return (
    <PlayerBarSurface
      pathname={pathname}
      currentEpisode={currentEpisode}
      currentFeed={currentFeed}
      isPlaying={isPlaying}
      isLoading={isLoading}
      playbackPhase={playbackPhase}
      currentTime={currentTime}
      duration={duration}
      playbackRate={playbackRate}
      liveCaptions={liveCaptions}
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
  currentEpisode,
  currentFeed,
  isPlaying,
  isLoading,
  playbackPhase,
  currentTime,
  duration,
  playbackRate,
  liveCaptions,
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
  const [podcastSeekSequence, setPodcastSeekSequence] =
    useState<PodcastSeekSequence | null>(null);
  const [showMobileSpeedMenu, setShowMobileSpeedMenu] = useState(false);
  const [isCurrentListOpen, setIsCurrentListOpen] = useState(false);
  const [currentList, setCurrentList] =
    useState<PodcastCurrentListResponse | null>(null);
  const [isCurrentListLoading, setIsCurrentListLoading] = useState(false);
  const [currentListError, setCurrentListError] = useState<string | null>(null);
  const [isMobileHubOpen, setIsMobileHubOpen] = useState(initialMobileHubOpen);
  const [isMobileHubVisible, setIsMobileHubVisible] =
    useState(initialMobileHubOpen);
  const [mobileHubView, setMobileHubView] =
    useState<MobileHubView>(initialMobileHubView);
  const currentListLoadSeqRef = useRef(0);
  const desktopSpeedHotkeyCollapseTimerRef = useRef<number | null>(null);
  const podcastSeekSequenceRef = useRef<PodcastSeekSequence | null>(null);
  const podcastSeekSequenceResetTimerRef = useRef<number | null>(null);

  const [progressPreview, setProgressPreview] =
    useState<ProgressPreview | null>(null);
  const episode = currentEpisode;
  const isRecovering = playbackPhase === "recovering";
  const hasPlaybackFailed = playbackPhase === "failed";
  const playbackStatusText = isRecovering
    ? t("podcast:player.reconnecting")
    : hasPlaybackFailed
      ? t("podcast:player.interruptedRetry")
      : null;
  const playbackToggleLabel = t(
    isRecovering
      ? "podcast:player.reconnectingAudio"
      : hasPlaybackFailed
        ? "podcast:player.retryPlaybackA11y"
        : isPlaying
          ? "podcast:player.pause"
          : "podcast:player.play",
  );
  const coverImage =
    resolveListCoverImageUrl(episode) || resolveListCoverImageUrl(currentFeed);
  const hasEpisode = Boolean(episode);
  const isUnifiedPlayerRoute = pathname.startsWith("/player/");
  const showMobileHub = pathname === "/nav" || pathname.startsWith("/podcast");
  const isAuthRoute = isAuthRoutePath(pathname);
  const shouldShowPlayerBar = shouldRenderPlayerBar({
    pathname,
    hasEpisode,
    showMobileHub,
    isUnifiedPlayerRoute,
  });
  const liveCaptionsActive =
    liveCaptions.status !== "idle" && liveCaptions.status !== "error";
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
  const nextBackwardPressCount =
    podcastSeekSequence?.direction === "backward"
      ? podcastSeekSequence.pressCount + 1
      : 1;
  const nextForwardPressCount =
    podcastSeekSequence?.direction === "forward"
      ? podcastSeekSequence.pressCount + 1
      : 1;
  const skipBackSeconds = getPodcastSeekSecondsForPressCount(
    nextBackwardPressCount,
  );
  const skipForwardSeconds = getPodcastSeekSecondsForPressCount(
    nextForwardPressCount,
  );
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

  const clearPodcastSeekSequenceResetTimer = useCallback(() => {
    if (podcastSeekSequenceResetTimerRef.current === null) return;
    window.clearTimeout(podcastSeekSequenceResetTimerRef.current);
    podcastSeekSequenceResetTimerRef.current = null;
  }, []);

  const triggerPodcastSeek = useCallback(
    (direction: PodcastSeekDirection) => {
      const now = Date.now();
      const previousSequence = podcastSeekSequenceRef.current;
      const continuesSequence = Boolean(
        previousSequence &&
        previousSequence.direction === direction &&
        now - previousSequence.lastTriggeredAtMs <
          PODCAST_SEEK_SEQUENCE_RESET_MS,
      );
      const pressCount = continuesSequence
        ? (previousSequence?.pressCount ?? 0) + 1
        : 1;
      const nextSequence: PodcastSeekSequence = {
        direction,
        pressCount,
        lastTriggeredAtMs: now,
      };
      const seconds = getPodcastSeekSecondsForPressCount(pressCount);

      podcastSeekSequenceRef.current = nextSequence;
      setPodcastSeekSequence(nextSequence);
      clearPodcastSeekSequenceResetTimer();
      podcastSeekSequenceResetTimerRef.current = window.setTimeout(() => {
        podcastSeekSequenceResetTimerRef.current = null;
        podcastSeekSequenceRef.current = null;
        setPodcastSeekSequence(null);
      }, PODCAST_SEEK_SEQUENCE_RESET_MS);
      skip(direction === "backward" ? -seconds : seconds);
    },
    [clearPodcastSeekSequenceResetTimer, skip],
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
        setIsCurrentListOpen(true);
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
        setIsCurrentListOpen(true);
      }
    } finally {
      if (currentListLoadSeqRef.current === requestSeq) {
        setIsCurrentListLoading(false);
      }
    }
  };

  const handleOpenCurrentList = () => {
    if (isCurrentListOpen) {
      setIsCurrentListOpen(false);
      return;
    }
    setDesktopSpeedExpandedManually(false);
    setShowMobileSpeedMenu(false);
    if (currentList) {
      setIsCurrentListOpen(true);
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
      setIsCurrentListOpen(false);
      return;
    }
    await playEpisode(
      item.episode,
      item.feed,
      0,
      null,
      buildPlaybackContextFromCurrentList(currentList),
    );
    setIsCurrentListOpen(false);
  };

  useEffect(
    () => () => {
      clearDesktopSpeedHotkeyCollapseTimer();
      clearPodcastSeekSequenceResetTimer();
    },
    [clearDesktopSpeedHotkeyCollapseTimer, clearPodcastSeekSequenceResetTimer],
  );

  useEffect(() => {
    clearPodcastSeekSequenceResetTimer();
    podcastSeekSequenceRef.current = null;
    setPodcastSeekSequence(null);
  }, [clearPodcastSeekSequenceResetTimer, episode?.id]);

  useEffect(() => {
    setDesktopSpeedExpandedManually(false);
    setShowMobileSpeedMenu(false);
  }, [pathname, setDesktopSpeedExpandedManually]);

  useEffect(() => {
    if (!isAuthRoute) {
      return;
    }
    setIsMobileHubOpen(false);
    setIsMobileHubVisible(false);
    setIsCurrentListOpen(false);
  }, [isAuthRoute]);

  useEffect(() => {
    if (!hasEpisode && mobileHubView === "player") {
      setMobileHubView("menu");
    }
  }, [hasEpisode, mobileHubView]);

  useEffect(() => {
    if (!isMobileHubOpen) {
      setShowMobileSpeedMenu(false);
      setIsCurrentListOpen(false);
    }
  }, [isMobileHubOpen]);

  useEffect(() => {
    if (mobileHubView !== "player") {
      setShowMobileSpeedMenu(false);
    }
  }, [mobileHubView]);

  useEffect(() => {
    if (isMobileHubOpen) {
      setIsMobileHubVisible(true);
      return;
    }

    const timer = window.setTimeout(() => {
      setIsMobileHubVisible(false);
    }, HUB_ANIMATION_MS);
    return () => {
      window.clearTimeout(timer);
    };
  }, [isMobileHubOpen]);

  useEffect(() => {
    if (!hasEpisode || !shouldShowPlayerBar) return;

    const handleKeyDown = (event: WindowEventMap["keydown"]) => {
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
      const seekDirection: PodcastSeekDirection | null =
        !hasModifier && event.key === "ArrowLeft"
          ? "backward"
          : !hasModifier && event.key === "ArrowRight"
            ? "forward"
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
    toggleLiveCaptions,
    triggerPodcastSeek,
    togglePlayPause,
  ]);

  useEffect(() => {
    if (!shouldShowPlayerBar) return;
    document.documentElement.style.setProperty(
      "--app-player-notice-clearance",
      "5rem",
    );
    return () => {
      document.documentElement.style.removeProperty(
        "--app-player-notice-clearance",
      );
    };
  }, [shouldShowPlayerBar]);

  if (!shouldShowPlayerBar) {
    return null;
  }

  const hasValidDuration = Number.isFinite(duration) && duration > 0;
  const safeCurrentTime =
    hasValidDuration && Number.isFinite(currentTime)
      ? Math.max(0, Math.min(currentTime, duration))
      : 0;
  const progress = hasValidDuration ? (safeCurrentTime / duration) * 100 : 0;
  const safeProgress = Math.max(0, Math.min(progress, 100));
  const bubbleCircumference = 2 * Math.PI * 22;
  const bubbleDash = (safeProgress / 100) * bubbleCircumference;
  const mobileBottomOffset =
    "calc(env(safe-area-inset-bottom,0px) + var(--app-mobile-bottom-nav-height, 0px) + 0.6rem)";
  const currentListItems = getCurrentPodcastListItems(currentList);
  const currentListSourceLabel = currentList?.source_name
    ? currentList.source_name
    : currentList?.source_type === "single"
      ? t("podcast:currentList.singleEpisode")
      : t("podcast:currentList.title");

  const updateProgressPreview = (event: MouseEvent<HTMLDivElement>) => {
    setProgressPreview(
      getProgressPreview(
        event.clientX,
        event.currentTarget.getBoundingClientRect(),
        duration,
      ),
    );
  };

  const seekFromProgressPointer = (event: MouseEvent<HTMLDivElement>) => {
    const preview = getProgressPreview(
      event.clientX,
      event.currentTarget.getBoundingClientRect(),
      duration,
    );
    if (preview) {
      seek(preview.seconds);
    }
  };

  const handleProgressKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    if (!hasValidDuration) return;

    const step = event.shiftKey ? 30 : 5;
    let nextTime: number | null = null;
    switch (event.key) {
      case "ArrowLeft":
      case "ArrowDown":
        nextTime = safeCurrentTime - step;
        break;
      case "ArrowRight":
      case "ArrowUp":
        nextTime = safeCurrentTime + step;
        break;
      case "Home":
        nextTime = 0;
        break;
      case "End":
        nextTime = duration;
        break;
      default:
        return;
    }

    event.preventDefault();
    seek(Math.max(0, Math.min(nextTime, duration)));
  };

  return (
    <>
      <LiveCaptionPanel
        status={liveCaptions.status}
        partialText={liveCaptions.partialText}
        recentSegments={liveCaptions.recentSegments}
        error={liveCaptions.error}
        onStop={() => void stopLiveCaptions()}
      />

      {episode ? (
        <div className="fixed inset-x-0 bottom-0 z-50 hidden border-t border-border-default bg-surface-card/95 shadow-2xl shadow-action-primary-bg/20 backdrop-blur-xl lg:block">
          <div
            className="group relative h-1 cursor-pointer bg-surface-raised transition-all duration-300 hover:h-2"
            role="slider"
            tabIndex={0}
            aria-label={t("podcast:player.position")}
            aria-valuemin={0}
            aria-valuemax={hasValidDuration ? duration : 0}
            aria-valuenow={safeCurrentTime}
            aria-valuetext={t("podcast:player.positionValue", {
              current: formatTime(safeCurrentTime),
              total: formatTime(duration),
            })}
            onMouseEnter={updateProgressPreview}
            onMouseMove={updateProgressPreview}
            onMouseLeave={() => setProgressPreview(null)}
            onFocus={() =>
              setProgressPreview({
                percent: safeProgress,
                seconds: safeCurrentTime,
              })
            }
            onBlur={() => setProgressPreview(null)}
            onKeyDown={handleProgressKeyDown}
            onClick={seekFromProgressPointer}
          >
            <div
              className="relative h-full bg-action-primary-bg shadow-[0_0_10px_rgba(var(--color-action-primary-bg-rgb),0.5)] transition-all duration-100 ease-linear"
              style={{ width: `${safeProgress}%` }}
            >
              <div className="absolute bottom-0 end-0 top-0 w-4 bg-gradient-to-r from-transparent to-surface-card/80 rtl:bg-gradient-to-l" />
            </div>

            <div
              className={`pointer-events-none absolute top-1/2 h-3 w-3 rounded-full bg-surface-card shadow-[0_0_15px_rgb(var(--color-action-primary-bg-rgb)/0.18)] transition-all duration-200 ${progressPreview ? "scale-100 opacity-100" : "scale-0 opacity-0"}`}
              style={{
                left: `${safeProgress}%`,
                transform: "translate(-50%, -50%)",
              }}
            />

            {progressPreview ? (
              <>
                <div
                  className="pointer-events-none absolute top-1/2 z-10 h-3 w-3 rounded-full border-2 border-surface-card bg-action-primary-bg shadow-lg"
                  style={{
                    left: `${progressPreview.percent}%`,
                    transform: "translate(-50%, -50%)",
                  }}
                />
                <div
                  role="tooltip"
                  className="pointer-events-none absolute bottom-full z-20 mb-2 -translate-x-1/2 whitespace-nowrap rounded-md border border-border-default bg-surface-canvas px-2 py-1 font-mono text-xs font-semibold text-text-primary shadow-lg"
                  style={{
                    left: `clamp(2rem, ${progressPreview.percent}%, calc(100% - 2rem))`,
                  }}
                >
                  {formatTime(progressPreview.seconds)}
                </div>
              </>
            ) : null}
          </div>

          <div
            data-testid="desktop-podcast-player-bar"
            className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-4 px-4 py-3 md:px-6"
          >
            <div className="flex items-center gap-3 flex-1 min-w-0">
              <div className="relative flex-shrink-0">
                {coverImage ? (
                  <CachedImage
                    src={coverImage}
                    alt=""
                    referrerPolicy="no-referrer"
                    className="h-12 w-12 rounded-md border border-border-default object-cover shadow-lg md:h-14 md:w-14"
                  />
                ) : (
                  <div className="flex h-12 w-12 items-center justify-center rounded-md border border-border-default bg-surface-raised md:h-14 md:w-14">
                    <Play className="w-5 h-5 md:w-6 md:h-6 text-action-primary-bg" />
                  </div>
                )}
                {isPlaying ? (
                  <div className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border border-border-default bg-surface-canvas">
                    <div className="w-3 h-3 bg-action-primary-bg rounded-full animate-pulse shadow-[0_0_8px_rgba(var(--color-action-primary-bg-rgb),0.8)]" />
                  </div>
                ) : null}
              </div>

              <DesktopPodcastTitle
                episodeTitle={episode.title}
                subtitle={playbackStatusText || currentFeed?.title}
                subtitleIsStatus={Boolean(playbackStatusText)}
              />
            </div>

            <div
              data-testid="desktop-podcast-playback-controls"
              className="flex shrink-0 items-center justify-self-center gap-2 md:gap-4"
            >
              <button
                onClick={() => triggerPodcastSeek("backward")}
                className="rounded-full p-2 text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary"
                title={skipBackLabel}
                aria-label={skipBackLabel}
                aria-keyshortcuts="ArrowLeft"
              >
                <SkipBack className="w-5 h-5" />
              </button>

              <button
                onClick={() => {
                  setDesktopSpeedExpandedManually(false);
                  togglePlayPause();
                }}
                disabled={isLoading}
                aria-label={playbackToggleLabel}
                className="rounded-full bg-action-primary-bg p-3 text-text-inverse shadow-[0_0_20px_rgba(var(--color-action-primary-bg-rgb),0.4)] transition-all hover:scale-105 hover:bg-action-primary-bg/90 active:scale-95 disabled:scale-100 disabled:opacity-50"
              >
                {isLoading ? (
                  <Loader2 className="w-5 h-5 animate-spin" />
                ) : isPlaying ? (
                  <Pause className="w-5 h-5 fill-current" />
                ) : (
                  <Play className="w-5 h-5 fill-current ml-0.5" />
                )}
              </button>

              <button
                onClick={() => triggerPodcastSeek("forward")}
                className="rounded-full p-2 text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary"
                title={skipForwardLabel}
                aria-label={skipForwardLabel}
                aria-keyshortcuts="ArrowRight"
              >
                <SkipForward className="w-5 h-5" />
              </button>
            </div>

            <div
              data-testid="desktop-podcast-trailing-controls"
              className="flex min-w-0 items-center justify-self-end gap-2 overflow-x-auto overscroll-x-contain no-scrollbar xl:gap-4"
            >
              <button
                type="button"
                onClick={handleOpenCurrentList}
                className={`shrink-0 rounded-full p-2 transition-colors ${
                  isCurrentListOpen
                    ? "bg-action-primary-bg/10 text-action-primary-bg"
                    : "text-text-muted hover:bg-surface-raised hover:text-text-primary"
                }`}
                title={t("podcast:currentList.title")}
                aria-label={t("podcast:player.openList")}
              >
                <ListMusic className="w-5 h-5" />
              </button>

              {isDesktopSpeedExpanded ? (
                <div
                  data-testid="desktop-podcast-speed-stepper"
                  className="flex h-9 shrink-0 items-center rounded-full border border-border-default bg-surface-raised text-text-primary"
                >
                  <button
                    type="button"
                    onClick={() => stepPlaybackRate(-1)}
                    disabled={!canDecreasePlaybackRate}
                    className="rounded-full p-2 text-text-muted transition-colors hover:bg-surface-card hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-35"
                    title={t("podcast:player.decreaseSpeed")}
                    aria-label={t("podcast:player.decreaseSpeed")}
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <button
                    type="button"
                    onClick={() => setDesktopSpeedExpandedManually(false)}
                    className="flex h-9 min-w-14 items-center justify-center gap-1 px-1 font-mono text-xs text-text-primary transition-colors hover:text-action-primary-bg"
                    title={t("podcast:player.collapseSpeed")}
                    aria-label={t("podcast:player.collapseSpeed")}
                    aria-expanded="true"
                  >
                    <Gauge className="h-4 w-4" />
                    <span aria-live="polite">{playbackRateLabel}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => stepPlaybackRate(1)}
                    disabled={!canIncreasePlaybackRate}
                    className="rounded-full p-2 text-text-muted transition-colors hover:bg-surface-card hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-35"
                    title={t("podcast:player.increaseSpeed")}
                    aria-label={t("podcast:player.increaseSpeed")}
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setDesktopSpeedExpandedManually(true)}
                  className="shrink-0 rounded-full p-2 text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary"
                  title={t("podcast:player.playbackSpeed", {
                    rate: playbackRateLabel,
                  })}
                  aria-label={t("podcast:player.playbackSpeed", {
                    rate: playbackRateLabel,
                  })}
                  aria-expanded="false"
                >
                  <Gauge className="h-5 w-5" />
                </button>
              )}

              <button
                type="button"
                onClick={toggleLiveCaptions}
                className={`shrink-0 rounded-full p-2 transition-colors ${
                  liveCaptionsActive
                    ? "bg-action-primary-bg/10 text-action-primary-bg"
                    : "text-text-muted hover:bg-surface-raised hover:text-text-primary"
                }`}
                title={liveCaptionButtonTitle}
                aria-label={liveCaptionButtonLabel}
                aria-pressed={liveCaptionsActive}
              >
                <Captions className="h-5 w-5" />
              </button>

              <div className="hidden w-28 shrink-0 text-right font-mono text-xs text-text-muted sm:block">
                <span className="text-action-primary-bg">
                  {formatTime(currentTime)}
                </span>
                <span className="mx-1">/</span>
                <span>{formatTime(duration)}</span>
              </div>

              <button
                onClick={stop}
                className="shrink-0 rounded-full p-2 text-text-muted transition-colors hover:bg-surface-raised hover:text-status-error-fg"
                title={t("podcast:player.close")}
              >
                <X className="w-5 h-5" />
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {isCurrentListOpen && episode ? (
        <CurrentPodcastListPanel
          className="fixed bottom-[5.5rem] end-4 z-[60] hidden w-96 overflow-hidden rounded-2xl border border-border-default bg-surface-card/95 shadow-2xl shadow-action-primary-bg/20 backdrop-blur-xl lg:block"
          sourceLabel={currentListSourceLabel}
          isLoading={isCurrentListLoading}
          error={currentListError}
          items={currentListItems}
          currentEpisodeId={episode.id}
          onClose={() => setIsCurrentListOpen(false)}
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
        <div
          className="fixed inset-x-3 z-[75] lg:hidden"
          style={{ bottom: mobileBottomOffset }}
        >
          {isMobileHubOpen ? (
            <button
              type="button"
              aria-label={t("podcast:player.closeHub")}
              onClick={() => setIsMobileHubOpen(false)}
              className="fixed inset-0 z-0"
            />
          ) : null}

          {isMobileHubVisible ? (
            <div
              className={`absolute inset-x-0 bottom-0 z-10 origin-bottom transition-all duration-200 ease-out ${
                isMobileHubOpen
                  ? "translate-y-0 scale-100 opacity-100"
                  : "pointer-events-none translate-y-2 scale-95 opacity-0"
              }`}
            >
              {mobileHubView === "player" && episode ? (
                <div
                  key="mobile-player-view"
                  className="relative animate-in fade-in zoom-in-95 slide-in-from-bottom-2 duration-200 overflow-visible rounded-2xl border border-border-default bg-surface-card/95 shadow-2xl shadow-action-primary-bg/20 backdrop-blur-xl"
                >
                  <div className="flex items-center justify-between rounded-t-2xl border-b border-border-default/70 bg-surface-raised/70 px-3 py-1.5">
                    <button
                      type="button"
                      onClick={() => setMobileHubView("menu")}
                      className="inline-flex items-center gap-1 rounded-full px-1.5 py-1 text-[10px] font-semibold text-text-muted transition hover:bg-surface-card hover:text-text-primary"
                    >
                      <BackChevronIcon className="h-3.5 w-3.5" />
                      {t("podcast:player.hub")}
                    </button>
                    <span className="text-[10px] font-bold uppercase tracking-wider text-text-muted">
                      {t("podcast:player.status.playing")}
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsMobileHubOpen(false)}
                      className="rounded-full p-1 text-text-muted transition hover:bg-surface-card hover:text-text-primary"
                      aria-label={t("podcast:player.closeHub")}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>

                  <div
                    className="relative h-1 cursor-pointer bg-surface-raised"
                    onClick={(e: MouseEvent<HTMLDivElement>) => {
                      const rect = e.currentTarget.getBoundingClientRect();
                      const percent = (e.clientX - rect.left) / rect.width;
                      seek(percent * duration);
                    }}
                  >
                    <div
                      className="h-full bg-action-primary-bg transition-all duration-100 ease-linear"
                      style={{ width: `${progress}%` }}
                    />
                  </div>

                  <div className="flex items-center gap-3 px-3 py-2.5">
                    <div className="flex min-w-0 flex-1 items-center gap-2.5">
                      {coverImage ? (
                        <CachedImage
                          src={coverImage}
                          alt=""
                          referrerPolicy="no-referrer"
                          className="h-9 w-9 rounded-md border border-border-default object-cover"
                        />
                      ) : (
                        <div className="flex h-9 w-9 items-center justify-center rounded-md border border-border-default bg-surface-raised">
                          <Play className="h-4 w-4 text-action-primary-bg" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <p className="truncate text-xs font-semibold text-text-primary">
                          {episode.title}
                        </p>
                        <p className="truncate text-[11px] text-text-muted">
                          {formatTime(currentTime)} / {formatTime(duration)}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-1">
                      <button
                        onClick={() => triggerPodcastSeek("backward")}
                        className="rounded-full p-1.5 text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary"
                        title={skipBackLabel}
                        aria-label={skipBackLabel}
                        aria-keyshortcuts="ArrowLeft"
                      >
                        <SkipBack className="h-4 w-4" />
                      </button>
                      <button
                        onClick={togglePlayPause}
                        disabled={isLoading}
                        aria-label={playbackToggleLabel}
                        className="rounded-full bg-action-primary-bg p-2 text-text-inverse transition disabled:opacity-50"
                      >
                        {isLoading ? (
                          <Loader2 className="h-4 w-4 animate-spin" />
                        ) : isPlaying ? (
                          <Pause className="h-4 w-4 fill-current" />
                        ) : (
                          <Play className="h-4 w-4 fill-current" />
                        )}
                      </button>

                      <button
                        onClick={() => triggerPodcastSeek("forward")}
                        className="rounded-full p-1.5 text-text-muted transition-colors hover:bg-surface-raised hover:text-text-primary"
                        title={skipForwardLabel}
                        aria-label={skipForwardLabel}
                        aria-keyshortcuts="ArrowRight"
                      >
                        <SkipForward className="h-4 w-4" />
                      </button>
                    </div>

                    <button
                      type="button"
                      onClick={handleOpenCurrentList}
                      className={`rounded-full p-1.5 transition-colors ${
                        isCurrentListOpen
                          ? "bg-action-primary-bg/10 text-action-primary-bg"
                          : "text-text-muted hover:bg-surface-raised hover:text-text-primary"
                      }`}
                      title={t("podcast:currentList.title")}
                      aria-label={t("podcast:player.openList")}
                    >
                      <ListMusic className="h-4 w-4" />
                    </button>

                    <div className="relative">
                      <button
                        onClick={() => setShowMobileSpeedMenu((open) => !open)}
                        className="inline-flex items-center gap-1 rounded-md border border-border-default bg-surface-raised px-1.5 py-1 text-[10px] font-mono text-text-primary"
                      >
                        <Gauge className="h-3 w-3 text-action-primary-bg" />
                        <span>{playbackRate}x</span>
                      </button>

                      {showMobileSpeedMenu ? (
                        <>
                          <div
                            className="fixed inset-0 z-40"
                            onClick={() => setShowMobileSpeedMenu(false)}
                          />
                          <div className="absolute bottom-full end-0 z-50 mb-2 min-w-[84px] overflow-hidden rounded-lg border border-border-default bg-surface-card shadow-xl">
                            {SPEED_OPTIONS.map((speed) => (
                              <button
                                key={`mobile-${speed}`}
                                onClick={() => {
                                  setPlaybackRate(speed);
                                  setShowMobileSpeedMenu(false);
                                }}
                                className={`w-full px-3 py-1.5 text-start text-xs font-mono ${
                                  playbackRate === speed
                                    ? "bg-action-primary-bg/20 text-action-primary-bg"
                                    : "text-text-primary hover:bg-surface-raised"
                                }`}
                              >
                                {speed}x
                              </button>
                            ))}
                          </div>
                        </>
                      ) : null}
                    </div>

                    <button
                      type="button"
                      onClick={toggleLiveCaptions}
                      className={`rounded-md border px-1.5 py-1 text-[10px] font-mono transition-colors ${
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

                    <button
                      onClick={stop}
                      className="rounded-full p-1.5 text-text-muted transition-colors hover:bg-surface-raised hover:text-status-error-fg"
                      title={t("podcast:player.close")}
                    >
                      <X className="h-4 w-4" />
                    </button>
                  </div>

                  {showMobileLiveCaptions ? (
                    <div className="border-t border-border-default/70 px-3 py-2">
                      <div className="mb-1 flex items-center justify-between gap-2">
                        <span className="text-[9px] font-mono uppercase tracking-[0.16em] text-action-primary-bg">
                          {t("podcast:player.liveCaptions.status", {
                            status: liveCaptionStatusLabel,
                          })}
                        </span>
                      </div>
                      {liveCaptions.error ? (
                        <p className="text-xs text-status-error-fg">
                          {t("podcast:player.liveCaptions.stoppedMessage")}
                        </p>
                      ) : (
                        <div className="space-y-0.5">
                          {latestMobileCaption && liveCaptions.partialText ? (
                            <p className="line-clamp-1 whitespace-pre-wrap text-[11px] leading-4 text-text-muted">
                              {latestMobileCaption}
                            </p>
                          ) : null}
                          <p className="line-clamp-2 whitespace-pre-wrap text-xs leading-5 text-text-primary">
                            {liveCaptions.partialText ||
                              latestMobileCaption ||
                              t("podcast:player.liveCaptions.listening")}
                          </p>
                        </div>
                      )}
                    </div>
                  ) : null}
                </div>
              ) : (
                <div
                  key="mobile-menu-view"
                  className="animate-in fade-in zoom-in-95 slide-in-from-bottom-2 duration-200 overflow-hidden rounded-2xl border border-border-default bg-surface-card/95 shadow-2xl shadow-action-primary-bg/20 backdrop-blur-xl"
                >
                  <div className="flex items-center justify-between border-b border-border-default/70 bg-surface-raised/70 px-3 py-2">
                    <span className="text-[10px] font-bold uppercase tracking-wider text-text-muted">
                      {t("podcast:player.quickActions")}
                    </span>
                    <button
                      type="button"
                      onClick={() => setIsMobileHubOpen(false)}
                      className="rounded-full p-1 text-text-muted transition hover:bg-surface-card hover:text-text-primary"
                      aria-label={t("podcast:player.closeHub")}
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  </div>
                  <div className="grid grid-cols-1 gap-2 px-3 py-3">
                    {episode ? (
                      <button
                        type="button"
                        onClick={() => setMobileHubView("player")}
                        className="flex items-center justify-between rounded-xl border border-border-default bg-surface-raised px-3 py-2.5 text-start transition hover:bg-surface-card"
                      >
                        <span className="inline-flex min-w-0 items-center gap-2">
                          <span className="inline-flex h-8 w-8 items-center justify-center rounded-full bg-surface-canvas text-action-primary-bg">
                            {isPlaying ? (
                              <Pause className="h-4 w-4 fill-current" />
                            ) : (
                              <Play className="h-4 w-4 fill-current" />
                            )}
                          </span>
                          <span className="min-w-0">
                            <span className="block text-xs font-semibold text-text-primary">
                              {t("podcast:player.status.playing")}
                            </span>
                            <span className="block truncate text-[10px] text-text-muted">
                              {episode.title}
                            </span>
                          </span>
                        </span>
                        <ForwardChevronIcon className="h-4 w-4 text-text-muted" />
                      </button>
                    ) : null}
                  </div>
                </div>
              )}
            </div>
          ) : null}

          {isCurrentListOpen && episode ? (
            <CurrentPodcastListPanel
              className="absolute inset-x-0 bottom-full z-30 mb-2 overflow-hidden rounded-2xl border border-border-default bg-surface-card/95 shadow-2xl shadow-action-primary-bg/20 backdrop-blur-xl"
              sourceLabel={currentListSourceLabel}
              isLoading={isCurrentListLoading}
              error={currentListError}
              items={currentListItems}
              currentEpisodeId={episode.id}
              onClose={() => setIsCurrentListOpen(false)}
              onRetry={() =>
                void loadCurrentListForPanel({
                  openAfterLoad: true,
                  showLoading: true,
                })
              }
              onSelect={(item) => void handleSelectCurrentListItem(item)}
            />
          ) : null}

          <div
            className={`absolute bottom-0 end-0 z-20 transition-all duration-200 ease-out ${
              isMobileHubOpen
                ? "pointer-events-none translate-y-1 scale-90 opacity-0"
                : "translate-y-0 scale-100 opacity-100"
            }`}
          >
            {playbackStatusText ? (
              <span
                role="status"
                aria-live="polite"
                className="absolute end-14 top-1/2 -translate-y-1/2 whitespace-nowrap rounded-full border border-border-default bg-surface-card/95 px-2.5 py-1 text-[11px] font-medium text-text-muted shadow-lg backdrop-blur-xl"
              >
                {playbackStatusText}
              </span>
            ) : null}
            <button
              type="button"
              onClick={() => {
                setIsMobileHubOpen(true);
                setMobileHubView("menu");
              }}
              className={`relative inline-flex h-12 w-12 items-center justify-center rounded-full border border-border-default bg-surface-card/95 shadow-xl backdrop-blur-xl transition duration-200 hover:scale-[1.04] active:scale-95 ${
                hasEpisode ? "ring-1 ring-action-primary-bg/25" : ""
              }`}
              aria-label={t("podcast:player.openQuickActions")}
            >
              {episode ? (
                <svg
                  className="pointer-events-none absolute inset-0 h-full w-full -rotate-90"
                  viewBox="0 0 48 48"
                  aria-hidden="true"
                >
                  <circle
                    cx="24"
                    cy="24"
                    r="22"
                    fill="none"
                    strokeWidth="2"
                    stroke="rgb(var(--color-border-default-rgb))"
                    opacity="0.5"
                  />
                  <circle
                    cx="24"
                    cy="24"
                    r="22"
                    fill="none"
                    strokeWidth="2.5"
                    stroke="rgb(var(--color-action-primary-bg-rgb))"
                    strokeLinecap="round"
                    strokeDasharray={`${bubbleDash} ${bubbleCircumference}`}
                    className="transition-[stroke-dasharray] duration-150"
                  />
                </svg>
              ) : null}

              {coverImage ? (
                <CachedImage
                  src={coverImage}
                  alt=""
                  referrerPolicy="no-referrer"
                  className="relative z-10 h-10 w-10 rounded-full border border-border-default object-cover"
                />
              ) : (
                <span className="relative z-10 inline-flex h-10 w-10 items-center justify-center rounded-full border border-border-default bg-surface-raised text-action-primary-bg">
                  {hasEpisode ? (
                    isPlaying ? (
                      <Pause className="h-4 w-4 fill-current" />
                    ) : (
                      <Play className="h-4 w-4 fill-current" />
                    )
                  ) : (
                    <MessageCircle className="h-4 w-4" />
                  )}
                </span>
              )}

              {isLoading ? (
                <span className="absolute -right-0.5 -top-0.5 inline-flex h-4 w-4 items-center justify-center rounded-full bg-action-primary-bg text-text-inverse shadow-lg">
                  <Loader2 className="h-2.5 w-2.5 animate-spin" />
                </span>
              ) : episode ? (
                <span
                  className={`absolute bottom-0.5 end-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-bg-surface ${
                    isPlaying
                      ? "bg-action-primary-bg animate-pulse"
                      : "bg-text-muted/80"
                  }`}
                />
              ) : null}
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}
