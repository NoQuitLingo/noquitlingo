import {
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
} from "react";
import {
  Gauge,
  ListMusic,
  Loader2,
  Minus,
  Pause,
  Play,
  Plus,
  RefreshCw,
  SkipBack,
  SkipForward,
} from "lucide-react";

import CachedImage from "../CachedImage";
import { ActionRail } from "../ui/ActionRail";
import { CoverRevealPlaceholder } from "../ui/CoverRevealPlaceholder";
import { OverflowMarquee } from "../ui/OverflowMarquee";
import { MiniPlayerBloomSurface } from "./MiniPlayerBloomSurface";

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

export function DesktopAudioProgressBar({
  currentTime,
  disabled = false,
  duration,
  formatTime,
  label,
  onSeek,
  valueText,
}: {
  currentTime: number;
  disabled?: boolean;
  duration: number;
  formatTime: (seconds: number) => string;
  label: string;
  onSeek: (seconds: number) => void;
  valueText: string;
}) {
  const [preview, setPreview] = useState<ProgressPreview | null>(null);
  const hasValidDuration = Number.isFinite(duration) && duration > 0;
  const safeCurrentTime =
    hasValidDuration && Number.isFinite(currentTime)
      ? Math.max(0, Math.min(currentTime, duration))
      : 0;
  const progress = hasValidDuration ? (safeCurrentTime / duration) * 100 : 0;
  const safeProgress = Math.max(0, Math.min(progress, 100));
  const unavailable = disabled || !hasValidDuration;

  const updatePreview = (event: MouseEvent<HTMLDivElement>) => {
    if (unavailable) return;
    setPreview(
      getProgressPreview(
        event.clientX,
        event.currentTarget.getBoundingClientRect(),
        duration,
      ),
    );
  };

  const seekFromPointer = (event: MouseEvent<HTMLDivElement>) => {
    if (unavailable) return;
    const next = getProgressPreview(
      event.clientX,
      event.currentTarget.getBoundingClientRect(),
      duration,
    );
    if (next) onSeek(next.seconds);
  };

  const seekFromKeyboard = (event: KeyboardEvent<HTMLDivElement>) => {
    if (unavailable) return;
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
    onSeek(Math.max(0, Math.min(nextTime, duration)));
  };

  return (
    <div
      className={`group relative h-1 bg-surface-raised transition-all duration-300 ${
        unavailable
          ? "cursor-not-allowed opacity-60"
          : "cursor-pointer hover:h-2"
      }`}
      role="slider"
      tabIndex={unavailable ? -1 : 0}
      aria-label={label}
      aria-disabled={unavailable}
      aria-valuemin={0}
      aria-valuemax={hasValidDuration ? duration : 0}
      aria-valuenow={safeCurrentTime}
      aria-valuetext={valueText}
      onMouseEnter={updatePreview}
      onMouseMove={updatePreview}
      onMouseLeave={() => setPreview(null)}
      onFocus={() =>
        !unavailable &&
        setPreview({ percent: safeProgress, seconds: safeCurrentTime })
      }
      onBlur={() => setPreview(null)}
      onKeyDown={seekFromKeyboard}
      onClick={seekFromPointer}
    >
      <div
        className="relative h-full bg-action-primary-bg shadow-[0_0_10px_rgba(var(--color-action-primary-bg-rgb),0.5)] transition-[width] duration-100 ease-linear"
        style={{ width: `${safeProgress}%` }}
      >
        <div className="absolute bottom-0 end-0 top-0 w-4 bg-gradient-to-r from-transparent to-surface-card/80 rtl:bg-gradient-to-l" />
      </div>

      <div
        aria-hidden="true"
        className={`pointer-events-none absolute top-1/2 h-3 w-3 rounded-full bg-surface-card shadow-[0_0_15px_rgb(var(--color-action-primary-bg-rgb)/0.18)] transition-all duration-200 ${
          preview ? "scale-100 opacity-100" : "scale-0 opacity-0"
        }`}
        style={{
          left: `${safeProgress}%`,
          transform: "translate(-50%, -50%)",
        }}
      />

      {preview ? (
        <>
          <div
            aria-hidden="true"
            className="pointer-events-none absolute top-1/2 z-10 h-3 w-3 rounded-full border-2 border-surface-card bg-action-primary-bg shadow-lg"
            style={{
              left: `${preview.percent}%`,
              transform: "translate(-50%, -50%)",
            }}
          />
          <div
            role="tooltip"
            className="pointer-events-none absolute bottom-full z-20 mb-2 -translate-x-1/2 whitespace-nowrap rounded-md border border-border-default bg-surface-canvas px-2 py-1 font-mono text-xs font-semibold text-text-primary shadow-lg"
            style={{
              left: `clamp(2rem, ${preview.percent}%, calc(100% - 2rem))`,
            }}
          >
            {formatTime(preview.seconds)}
          </div>
        </>
      ) : null}
    </div>
  );
}

export function DesktopAudioPlayerIdentity({
  coverFit = "cover",
  coverUrl,
  isPlaying,
  subtitle,
  subtitleIsStatus = false,
  testId,
  title,
  titleLabel,
}: {
  coverFit?: "contain" | "cover";
  coverUrl?: string | null;
  isPlaying: boolean;
  subtitle?: string | null;
  subtitleIsStatus?: boolean;
  testId?: string;
  title: string;
  titleLabel: string;
}) {
  return (
    <>
      <div className="relative flex-shrink-0">
        <div
          className={`cover-reveal-boundary relative flex h-12 w-12 items-center justify-center overflow-hidden rounded-md border border-border-default bg-surface-raised md:h-14 md:w-14 ${coverUrl ? "shadow-lg" : ""}`}
        >
          {coverUrl ? (
            <CachedImage
              src={coverUrl}
              canvasReadable
              data-mini-player-artwork
              alt=""
              referrerPolicy="no-referrer"
              className={`peer absolute inset-0 h-full w-full ${coverFit === "contain" ? "object-contain" : "object-cover"}`}
            />
          ) : null}
          <Play
            aria-hidden="true"
            className="h-5 w-5 text-action-primary-bg peer-data-[client-media-state=ready]:invisible md:h-6 md:w-6"
          />
          {coverUrl ? <CoverRevealPlaceholder variant="default" /> : null}
        </div>
        {isPlaying ? (
          <div className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border border-border-default bg-surface-canvas">
            <div className="h-3 w-3 animate-pulse rounded-full bg-action-primary-bg shadow-[0_0_8px_rgba(var(--color-action-primary-bg-rgb),0.8)]" />
          </div>
        ) : null}
      </div>

      <div className="flex min-w-0 max-w-full flex-col justify-center">
        <OverflowMarquee
          text={title}
          label={titleLabel}
          testId={testId}
          textClassName="text-sm font-semibold text-text-primary drop-shadow-sm"
        />
        <p
          className="truncate text-xs text-text-muted transition-colors hover:text-action-primary-bg"
          role={subtitleIsStatus ? "status" : undefined}
          aria-live={subtitleIsStatus ? "polite" : undefined}
        >
          {subtitle}
        </p>
      </div>
    </>
  );
}

// One desktop shell owns the progress rail, identity slot, control alignment,
// spacing, and surface treatment for both Podcast and Audiobook playback.
export function DesktopAudioPlayerBar({
  className = "",
  artworkKey,
  playing = false,
  currentTime,
  duration,
  formatTime,
  leading,
  onSeek,
  playback,
  progressDisabled = false,
  progressLabel,
  progressValueText,
  trailing,
}: {
  className?: string;
  artworkKey?: string | null;
  playing?: boolean;
  currentTime: number;
  duration: number;
  formatTime: (seconds: number) => string;
  leading: ReactNode;
  onSeek: (seconds: number) => void;
  playback: ReactNode;
  progressDisabled?: boolean;
  progressLabel: string;
  progressValueText: string;
  trailing: ReactNode;
}) {
  return (
    <div
      className={`fixed inset-x-0 bottom-0 z-50 border-t border-border-default bg-surface-canvas shadow-2xl shadow-action-primary-bg/20 ${className}`}
    >
      <DesktopAudioProgressBar
        currentTime={currentTime}
        disabled={progressDisabled}
        duration={duration}
        formatTime={formatTime}
        label={progressLabel}
        onSeek={onSeek}
        valueText={progressValueText}
      />
      <MiniPlayerBloomSurface artworkKey={artworkKey} playing={playing}>
        <DesktopAudioPlayerBarLayout
          leading={leading}
          playback={playback}
          trailing={trailing}
        />
      </MiniPlayerBloomSurface>
    </div>
  );
}

// Presentation only: Podcast owns playback/recovery/shortcuts. Other audio
// surfaces can reuse the same desktop controls without mounting that runtime.
export function DesktopAudioPlayerBarLayout({
  leading,
  playback,
  trailing,
}: {
  leading: ReactNode;
  playback: ReactNode;
  trailing: ReactNode;
}) {
  return (
    <div
      data-testid="desktop-podcast-player-bar"
      className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-4 px-4 py-3 md:px-6"
    >
      <div className="flex min-w-0 items-center gap-3">{leading}</div>
      {playback}
      <ActionRail
        testId="desktop-podcast-trailing-controls"
        className="min-w-0 max-w-full justify-self-end"
        scrollClassName="flex items-center gap-2 xl:gap-4"
      >
        {trailing}
      </ActionRail>
    </div>
  );
}

export function DesktopAudioPlaybackControls({
  isPlaying,
  isLoading = false,
  retry = false,
  disabled = false,
  skipDisabled = false,
  compact = false,
  keyboardShortcuts = false,
  toggleLabel,
  backLabel,
  forwardLabel,
  onToggle,
  onBack,
  onForward,
}: {
  isPlaying: boolean;
  isLoading?: boolean;
  retry?: boolean;
  disabled?: boolean;
  skipDisabled?: boolean;
  compact?: boolean;
  keyboardShortcuts?: boolean;
  toggleLabel: string;
  backLabel: string;
  forwardLabel: string;
  onToggle: () => void;
  onBack: () => void;
  onForward: () => void;
}) {
  const iconClass = compact ? "h-4 w-4" : "h-5 w-5";
  const PlaybackIcon = isLoading
    ? Loader2
    : retry
      ? RefreshCw
      : isPlaying
        ? Pause
        : Play;
  const skipClass = `rounded-full text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary disabled:opacity-50 ${compact ? "p-1.5" : "p-2"}`;
  return (
    <div
      data-testid={compact ? undefined : "desktop-podcast-playback-controls"}
      className={`flex shrink-0 items-center justify-self-center ${compact ? "gap-1" : "gap-2 md:gap-4"}`}
    >
      <button
        type="button"
        onClick={onBack}
        disabled={skipDisabled}
        className={skipClass}
        title={backLabel}
        aria-label={backLabel}
        aria-keyshortcuts={keyboardShortcuts ? "ArrowLeft" : undefined}
      >
        <SkipBack className={iconClass} />
      </button>
      <button
        type="button"
        onClick={onToggle}
        disabled={isLoading || disabled}
        aria-label={toggleLabel}
        className={`rounded-full bg-action-primary-bg text-text-inverse transition-all hover:bg-action-primary-bg/90 active:scale-95 disabled:scale-100 disabled:opacity-50 ${compact ? "p-2" : "p-3 shadow-[0_0_20px_rgba(var(--color-action-primary-bg-rgb),0.4)] hover:scale-105"}`}
      >
        <PlaybackIcon
          className={`${iconClass} ${isLoading ? "animate-spin motion-reduce:animate-none" : retry ? "" : isPlaying ? "fill-current" : "ml-0.5 fill-current"}`}
        />
      </button>
      <button
        type="button"
        onClick={onForward}
        disabled={skipDisabled}
        className={skipClass}
        title={forwardLabel}
        aria-label={forwardLabel}
        aria-keyshortcuts={keyboardShortcuts ? "ArrowRight" : undefined}
      >
        <SkipForward className={iconClass} />
      </button>
    </div>
  );
}

export function AudioPlayerListButton({
  label,
  title = label,
  open,
  onOpen,
  compact = false,
}: {
  label: string;
  title?: string;
  open: boolean;
  onOpen: () => void;
  compact?: boolean;
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      title={title}
      aria-label={label}
      aria-expanded={open}
      className={`shrink-0 rounded-full transition-colors ${compact ? "p-1.5" : "p-2"} ${
        open
          ? "bg-action-primary-bg/10 text-action-primary-bg"
          : "text-text-muted hover:bg-surface-raisedHover hover:text-text-primary"
      }`}
    >
      <ListMusic className={compact ? "h-4 w-4" : "h-5 w-5"} />
    </button>
  );
}

export function DesktopAudioSpeedControl({
  expanded,
  rateLabel,
  expandLabel,
  collapseLabel,
  decreaseLabel,
  increaseLabel,
  canDecrease,
  canIncrease,
  onExpand,
  onCollapse,
  onDecrease,
  onIncrease,
}: {
  expanded: boolean;
  rateLabel: string;
  expandLabel: string;
  collapseLabel: string;
  decreaseLabel: string;
  increaseLabel: string;
  canDecrease: boolean;
  canIncrease: boolean;
  onExpand: () => void;
  onCollapse: () => void;
  onDecrease: () => void;
  onIncrease: () => void;
}) {
  return expanded ? (
    <div
      data-testid="desktop-podcast-speed-stepper"
      className="flex h-9 shrink-0 items-center rounded-full border border-border-default bg-surface-raised text-text-primary"
    >
      <button
        type="button"
        onClick={onDecrease}
        disabled={!canDecrease}
        className="rounded-full p-2 text-text-muted transition-colors hover:bg-surface-cardHover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-35"
        title={decreaseLabel}
        aria-label={decreaseLabel}
      >
        <Minus className="h-4 w-4" />
      </button>
      <button
        type="button"
        onClick={onCollapse}
        className="flex h-9 min-w-14 items-center justify-center gap-1 px-1 font-mono text-xs text-text-primary transition-colors hover:text-action-primary-bg"
        title={collapseLabel}
        aria-label={collapseLabel}
        aria-expanded="true"
      >
        <Gauge className="h-4 w-4" />
        <span aria-live="polite">{rateLabel}</span>
      </button>
      <button
        type="button"
        onClick={onIncrease}
        disabled={!canIncrease}
        className="rounded-full p-2 text-text-muted transition-colors hover:bg-surface-cardHover hover:text-text-primary disabled:cursor-not-allowed disabled:opacity-35"
        title={increaseLabel}
        aria-label={increaseLabel}
      >
        <Plus className="h-4 w-4" />
      </button>
    </div>
  ) : (
    <button
      type="button"
      onClick={onExpand}
      className="shrink-0 rounded-full p-2 text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary"
      title={expandLabel}
      aria-label={expandLabel}
      aria-expanded="false"
    >
      <Gauge className="h-5 w-5" />
    </button>
  );
}
