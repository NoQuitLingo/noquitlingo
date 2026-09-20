import type { ReactNode } from "react";
import {
  Gauge,
  Loader2,
  Minus,
  Pause,
  Play,
  Plus,
  SkipBack,
  SkipForward,
} from "lucide-react";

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
      <div
        data-testid="desktop-podcast-trailing-controls"
        className="flex min-w-0 items-center justify-self-end gap-2 overflow-x-auto overscroll-x-contain no-scrollbar xl:gap-4"
      >
        {trailing}
      </div>
    </div>
  );
}

export function DesktopAudioPlaybackControls({
  isPlaying,
  isLoading = false,
  disabled = false,
  toggleLabel,
  backLabel,
  forwardLabel,
  onToggle,
  onBack,
  onForward,
}: {
  isPlaying: boolean;
  isLoading?: boolean;
  disabled?: boolean;
  toggleLabel: string;
  backLabel: string;
  forwardLabel: string;
  onToggle: () => void;
  onBack: () => void;
  onForward: () => void;
}) {
  return (
    <div
      data-testid="desktop-podcast-playback-controls"
      className="flex shrink-0 items-center justify-self-center gap-2 md:gap-4"
    >
      <button
        onClick={onBack}
        className="rounded-full p-2 text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary"
        title={backLabel}
        aria-label={backLabel}
        aria-keyshortcuts="ArrowLeft"
      >
        <SkipBack className="w-5 h-5" />
      </button>
      <button
        onClick={onToggle}
        disabled={isLoading || disabled}
        aria-label={toggleLabel}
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
        onClick={onForward}
        className="rounded-full p-2 text-text-muted transition-colors hover:bg-surface-raisedHover hover:text-text-primary"
        title={forwardLabel}
        aria-label={forwardLabel}
        aria-keyshortcuts="ArrowRight"
      >
        <SkipForward className="w-5 h-5" />
      </button>
    </div>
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
