import { Check, Loader2, Music, Pause, Play } from "lucide-react";
import PodcastArtworkImage from "./PodcastArtworkImage";

interface PodcastCoverPlayButtonProps {
  imageUrl?: string | null;
  isCurrent: boolean;
  isPlaying: boolean;
  isLoading?: boolean;
  isFinished?: boolean;
  isDownloading?: boolean;
  downloadProgress?: number;
  sizeClassName?: string;
  iconClassName?: string;
  fallbackIconClassName?: string;
  "aria-describedby"?: string;
  onClick?: () => void;
}

export default function PodcastCoverPlayButton({
  imageUrl,
  isCurrent,
  isPlaying,
  isLoading = false,
  isFinished = false,
  isDownloading = false,
  downloadProgress = 0,
  sizeClassName = "w-14 h-14 sm:w-16 sm:h-16",
  iconClassName = "w-4 h-4 sm:w-5 sm:h-5",
  fallbackIconClassName = "w-6 h-6",
  "aria-describedby": describedBy,
  onClick,
}: PodcastCoverPlayButtonProps) {
  return (
    <button
      onClick={() => !isDownloading && onClick?.()}
      disabled={isDownloading}
      aria-describedby={describedBy}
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
        <div className="flex h-full w-full items-center justify-center bg-surface-raised text-text-muted">
          <Music className={fallbackIconClassName} />
        </div>
      )}

      <div
        className={`absolute inset-0 flex items-center justify-center transition-colors ${
          isCurrent
            ? "bg-surface-mediaCanvas/60"
            : "bg-surface-mediaCanvas/65 group-hover:bg-surface-mediaCanvas/60"
        }`}
      >
        {isDownloading ? (
          <div className="relative w-6 h-6 sm:w-8 sm:h-8">
            <svg className="w-6 h-6 sm:w-8 sm:h-8 -rotate-90">
              <circle
                cx="50%"
                cy="50%"
                r="45%"
                strokeWidth="3"
                stroke="currentColor"
                fill="none"
                className="text-text-muted"
              />
              <circle
                cx="50%"
                cy="50%"
                r="45%"
                strokeWidth="3"
                stroke="currentColor"
                fill="none"
                className="text-action-primary-bg"
                strokeDasharray={`${downloadProgress} 100`}
                strokeLinecap="round"
              />
            </svg>
          </div>
        ) : isLoading ? (
          <Loader2
            className={`${iconClassName} text-[var(--color-overlay-white)] animate-spin`}
          />
        ) : isPlaying ? (
          <Pause
            className={`${iconClassName} text-[var(--color-overlay-white)] fill-current`}
          />
        ) : isFinished ? (
          <Check
            className={`${iconClassName} text-status-success-fg stroke-[3]`}
          />
        ) : (
          <Play
            className={`${iconClassName} ml-0.5 text-[var(--color-overlay-white)] fill-current`}
          />
        )}
      </div>

      {isDownloading && (
        <span className="absolute bottom-1 left-1/2 -translate-x-1/2 rounded bg-action-primary-bg/70 px-1 text-[8px] font-mono font-bold text-text-inverse">
          {downloadProgress}%
        </span>
      )}
    </button>
  );
}
