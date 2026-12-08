import { Loader2, Music, Pause, Play } from "lucide-react";
import PodcastArtworkImage from "./PodcastArtworkImage";

interface PodcastCoverPlayButtonProps {
  imageUrl?: string | null;
  isCurrent: boolean;
  isPlaying: boolean;
  isLoading?: boolean;
  isDownloading?: boolean;
  downloadProgress?: number;
  sizeClassName?: string;
  iconClassName?: string;
  fallbackIconClassName?: string;
  "aria-describedby"?: string;
  "aria-description"?: string;
  onClick?: () => void;
}

export default function PodcastCoverPlayButton({
  imageUrl,
  isCurrent,
  isPlaying,
  isLoading = false,
  isDownloading = false,
  downloadProgress = 0,
  sizeClassName = "w-14 h-14 sm:w-16 sm:h-16",
  iconClassName = "size-3",
  fallbackIconClassName = "w-6 h-6",
  "aria-describedby": describedBy,
  "aria-description": description,
  onClick,
}: PodcastCoverPlayButtonProps) {
  return (
    <button
      onClick={() => !isDownloading && onClick?.()}
      disabled={isDownloading}
      aria-describedby={describedBy}
      aria-description={description}
      className={`relative ${sizeClassName} rounded-xl overflow-hidden border transition-all duration-300 flex-shrink-0 ${
        isCurrent
          ? "border-action-primary-bg/50 shadow-[0_0_20px_rgba(var(--color-action-primary-bg-rgb),0.25)]"
          : "border-border-default hover:border-border-hover"
      } ${isDownloading ? "cursor-default" : "hover:scale-105"}`}
      title={isDownloading ? "Downloading" : "Play"}
    >
      {imageUrl ? (
        <PodcastArtworkImage
          src={imageUrl}
          alt=""
          className="w-full h-full object-cover"
          referrerPolicy="no-referrer"
        />
      ) : (
        <span className="flex h-full w-full items-center justify-center bg-surface-raised pb-4 pe-4 text-text-muted">
          <Music className={fallbackIconClassName} />
        </span>
      )}

      <span className="absolute bottom-1 end-1 flex h-5 min-w-5 items-center justify-center rounded-full bg-[rgb(var(--color-overlay-scrim-rgb)_/_0.58)] text-[var(--color-overlay-white)]">
        {isDownloading ? (
          <span className="flex items-center gap-0.5 px-1 font-mono text-[8px] font-bold">
            <svg
              aria-hidden="true"
              viewBox="0 0 16 16"
              className="size-3 -rotate-90"
            >
              <circle
                cx="8"
                cy="8"
                r="6"
                strokeWidth="2"
                stroke="currentColor"
                fill="none"
                className="opacity-40"
              />
              <circle
                cx="8"
                cy="8"
                r="6"
                strokeWidth="2"
                stroke="currentColor"
                fill="none"
                pathLength={100}
                strokeDasharray={`${downloadProgress} 100`}
                strokeLinecap="round"
              />
            </svg>
            {downloadProgress}%
          </span>
        ) : isLoading ? (
          <Loader2 className={`${iconClassName} animate-spin`} />
        ) : isPlaying ? (
          <Pause className={iconClassName} />
        ) : (
          <Play className={iconClassName} />
        )}
      </span>
    </button>
  );
}
