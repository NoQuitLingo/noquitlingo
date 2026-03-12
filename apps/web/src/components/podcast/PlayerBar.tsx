/**
 * PlayerBar - Persistent footer player for podcast playback.
 * Enhanced with playback speed control and improved styling.
 */

import { usePodcast } from "../../context/PodcastContext";
import {
  Play,
  Pause,
  SkipBack,
  SkipForward,
  X,
  Loader2,
  Gauge,
} from "lucide-react";
import { useState } from "react";
import type { MouseEvent } from "react";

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

const SPEED_OPTIONS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];

export default function PlayerBar() {
  const {
    currentEpisode,
    currentFeed,
    isPlaying,
    isLoading,
    currentTime,
    duration,
    playbackRate,
    togglePlayPause,
    skip,
    seek,
    stop,
    setPlaybackRate,
  } = usePodcast();

  const [showSpeedMenu, setShowSpeedMenu] = useState(false);

  const [isHoveringProgress, setIsHoveringProgress] = useState(false);
  const coverImage =
    currentEpisode?.image_url ?? currentFeed?.image_url ?? undefined;

  if (!currentEpisode) return null;

  const progress = duration > 0 ? (currentTime / duration) * 100 : 0;

  return (
    <div className="fixed bottom-0 left-0 right-0 z-50 border-t border-border-default bg-bg-surface/95 shadow-2xl shadow-accent-primary/20 backdrop-blur-xl">
      {/* Progress bar container */}
      <div
        className="group relative h-1 cursor-pointer bg-bg-elevated transition-all duration-300 hover:h-2"
        onMouseEnter={() => setIsHoveringProgress(true)}
        onMouseLeave={() => setIsHoveringProgress(false)}
        onClick={(e: MouseEvent<HTMLDivElement>) => {
          const rect = e.currentTarget.getBoundingClientRect();
          const percent = (e.clientX - rect.left) / rect.width;
          seek(percent * duration);
        }}
      >
        {/* Progress fill */}
        <div
          className="h-full bg-accent-primary shadow-[0_0_10px_rgba(var(--color-accent-primary-rgb),0.5)] transition-all duration-100 ease-linear relative"
          style={{ width: `${progress}%` }}
        >
          {/* Glow effect at the tip */}
          <div className="absolute bottom-0 right-0 top-0 w-4 bg-gradient-to-r from-transparent to-bg-surface/80" />
        </div>

        {/* Prominent thumb indicator - visible on hover or drag */}
        <div
          className={`pointer-events-none absolute top-1/2 h-3 w-3 -translate-y-1/2 rounded-full bg-bg-surface shadow-[0_0_15px_rgb(var(--color-accent-primary-rgb)/0.18)] transition-all duration-200 ${isHoveringProgress ? "scale-100 opacity-100" : "scale-0 opacity-0"}`}
          style={{ left: `${progress}%`, transform: `translate(-50%, -50%)` }}
        />
      </div>

      <div className="flex items-center gap-4 px-4 py-3 md:px-6">
        {/* Episode info */}
        <div className="flex items-center gap-3 flex-1 min-w-0">
          <div className="relative flex-shrink-0">
            {coverImage ? (
              <img
                src={coverImage}
                alt=""
                referrerPolicy="no-referrer"
                className="h-12 w-12 rounded-md border border-border-default object-cover shadow-lg md:h-14 md:w-14"
              />
            ) : (
              <div className="flex h-12 w-12 items-center justify-center rounded-md border border-border-default bg-bg-elevated md:h-14 md:w-14">
                <Play className="w-5 h-5 md:w-6 md:h-6 text-accent-primary" />
              </div>
            )}
            {/* Playing indicator */}
            {isPlaying && (
              <div className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border border-border-default bg-bg-base">
                <div className="w-3 h-3 bg-accent-primary rounded-full animate-pulse shadow-[0_0_8px_rgba(var(--color-accent-primary-rgb),0.8)]" />
              </div>
            )}
          </div>

          <div className="min-w-0 flex flex-col justify-center">
            <p className="truncate text-sm font-semibold text-text-primary drop-shadow-sm">
              {currentEpisode.title}
            </p>
            <p className="cursor-pointer truncate text-xs text-text-muted transition-colors hover:text-accent-primary">
              {currentFeed?.title}
            </p>
          </div>
        </div>

        {/* Controls */}
        <div className="flex items-center gap-2 md:gap-4">
          <button
            onClick={() => skip(-15)}
            className="rounded-full p-2 text-text-muted transition-colors hover:bg-bg-elevated hover:text-text-primary"
            title="Back 15s"
          >
            <SkipBack className="w-5 h-5" />
          </button>

          <button
            onClick={togglePlayPause}
            disabled={isLoading}
            className="rounded-full bg-accent-primary p-3 text-text-inverse shadow-[0_0_20px_rgba(var(--color-accent-primary-rgb),0.4)] transition-all hover:scale-105 hover:bg-accent-primary/90 active:scale-95 disabled:scale-100 disabled:opacity-50"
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
            onClick={() => skip(30)}
            className="rounded-full p-2 text-text-muted transition-colors hover:bg-bg-elevated hover:text-text-primary"
            title="Forward 30s"
          >
            <SkipForward className="w-5 h-5" />
          </button>
        </div>

        <div className="relative">
          <button
            onClick={() => setShowSpeedMenu(!showSpeedMenu)}
            className="flex items-center gap-1 rounded-lg border border-border-default bg-bg-elevated px-2 py-1 text-xs text-text-primary transition-colors hover:bg-bg-surface md:px-3 md:py-1.5 md:text-sm"
          >
            <Gauge className="w-3 h-3 md:w-4 md:h-4 text-accent-primary" />
            <span className="font-mono">{playbackRate}x</span>
          </button>

          {showSpeedMenu && (
            <>
              <div
                className="fixed inset-0 z-40"
                onClick={() => setShowSpeedMenu(false)}
              />
              <div className="absolute bottom-full right-0 z-50 mb-2 min-w-[80px] overflow-hidden rounded-lg border border-border-default bg-bg-surface shadow-xl backdrop-blur-xl md:min-w-[100px]">
                {SPEED_OPTIONS.map((speed) => (
                  <button
                    key={speed}
                    onClick={() => {
                      setPlaybackRate(speed);
                      setShowSpeedMenu(false);
                    }}
                    className={`w-full px-3 md:px-4 py-1.5 md:py-2 text-xs md:text-sm text-left font-mono transition-colors ${
                      playbackRate === speed
                        ? "bg-accent-primary/20 text-accent-primary"
                        : "text-text-primary hover:bg-bg-elevated"
                    }`}
                  >
                    {speed}x
                  </button>
                ))}
              </div>
            </>
          )}
        </div>

        {/* Time */}
        <div className="hidden w-28 text-right font-mono text-xs text-text-muted sm:block">
          <span className="text-accent-primary">{formatTime(currentTime)}</span>
          <span className="mx-1">/</span>
          <span>{formatTime(duration)}</span>
        </div>

        {/* Close */}
        <button
          onClick={stop}
          className="rounded-full p-2 text-text-muted transition-colors hover:bg-bg-elevated hover:text-semantic-danger"
          title="Close player"
        >
          <X className="w-5 h-5" />
        </button>
      </div>
    </div>
  );
}
