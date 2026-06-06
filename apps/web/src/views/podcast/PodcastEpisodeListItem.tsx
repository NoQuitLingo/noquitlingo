import type { MouseEvent, ReactNode, Ref } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  CloudOff,
  Heart,
  ListPlus,
  Loader2,
  MinusCircle,
} from "lucide-react";
import PodcastCoverPlayButton from "../../components/podcast/PodcastCoverPlayButton";
import EpisodeSwipeCard from "../../components/podcast/EpisodeSwipeCard";
import type { SwipeAction } from "../../components/podcast/episodeSwipeShared";
import type {
  TranscriptIconKind,
} from "../../components/podcast/transcriptStatus";
import { formatDate, formatDuration, formatFileSize } from "./podcastFeedFormat";
import { resolveListCoverImageUrl } from "../../utils/coverResource";

const cleanOptionalString = (value: unknown): string | undefined => {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
};

export interface PodcastEpisodeListItemEpisode {
  id: number;
  title: string;
  image_url?: string | null;
  artwork?: {
    thumbnail_url?: string | null;
    image_url?: string | null;
    version?: string | null;
  } | null;
  published_at?: string | null;
  duration_seconds?: number;
  file_size?: number;
  chapters?: unknown[];
}

interface PodcastEpisodeListItemProps {
  episode: PodcastEpisodeListItemEpisode;
  feedImageUrl?: string | null;
  feedImageSourceUrl?: string | null;
  itemRef?: Ref<HTMLDivElement>;
  isCurrentEpisode: boolean;
  isPlaying: boolean;
  isLoading: boolean;
  isFinished: boolean;
  isOffline: boolean;
  position: number;
  progressPercent: number;
  isDownloading: boolean;
  isDownloadError: boolean;
  isFavorite: boolean;
  isFavoriteLoading?: boolean;
  mobileActions: SwipeAction[];
  swipedEpisodeId: number | string | null;
  onSwipedEpisodeChange: (id: number | string | null) => void;
  showSwipeHint: boolean;
  showTranscriptActionHint: boolean;
  transcriptStatusIconKind: TranscriptIconKind;
  transcriptBadgeMeta: { label: string; className: string };
  onPlay: () => void;
  onToggleFavorite: () => void;
  onOpenPlaylist: () => void;
  intensiveListeningButton: ReactNode;
  downloadButton: ReactNode;
}

export default function PodcastEpisodeListItem({
  episode,
  feedImageUrl,
  feedImageSourceUrl,
  itemRef,
  isCurrentEpisode,
  isPlaying,
  isLoading,
  isFinished,
  isOffline,
  position,
  progressPercent,
  isDownloading,
  isDownloadError,
  isFavorite,
  isFavoriteLoading,
  mobileActions,
  swipedEpisodeId,
  onSwipedEpisodeChange,
  showSwipeHint,
  showTranscriptActionHint,
  transcriptStatusIconKind,
  transcriptBadgeMeta,
  onPlay,
  onToggleFavorite,
  onOpenPlaylist,
  intensiveListeningButton,
  downloadButton,
}: PodcastEpisodeListItemProps) {
  const episodeImageSource =
    cleanOptionalString(episode.artwork?.image_url) ||
    cleanOptionalString(episode.image_url);
  const feedImageSource =
    cleanOptionalString(feedImageSourceUrl) || cleanOptionalString(feedImageUrl);
  const usesFeedImage = Boolean(
    episodeImageSource && feedImageSource && episodeImageSource === feedImageSource,
  );
  const imageUrl =
    (usesFeedImage ? resolveListCoverImageUrl({ image_url: feedImageUrl }) : undefined) ||
    resolveListCoverImageUrl(episode) ||
    resolveListCoverImageUrl({ image_url: feedImageUrl });

  return (
    <div ref={itemRef}>
      <EpisodeSwipeCard
        episodeId={episode.id}
        actions={mobileActions}
        expandedId={swipedEpisodeId}
        onExpandedChange={onSwipedEpisodeChange}
        showSwipeHint={showSwipeHint}
        swipeHintText="Swipe left for quick actions"
        className={`${
          isCurrentEpisode
            ? "bg-action-primary-bg/10 border-action-primary-bg/30 shadow-[0_0_30px_rgba(var(--color-action-primary-bg-rgb),0.1)]"
            : isFinished
              ? "bg-surface-raised/70 border-border/60 opacity-60 hover:opacity-100"
              : "bg-surface-card/95 backdrop-blur-sm border-border hover:border-border-hover hover:bg-surface-card"
        } border`}
      >
        <div className="flex items-center gap-3 sm:gap-4 p-3 sm:p-4">
          <PodcastCoverPlayButton
            imageUrl={imageUrl}
            isCurrent={isCurrentEpisode}
            isPlaying={isCurrentEpisode && isPlaying}
            isLoading={isCurrentEpisode && isLoading}
            isFinished={isFinished}
            onClick={onPlay}
            sizeClassName="w-10 h-10 sm:w-12 sm:h-12"
            iconClassName="w-4 h-4 sm:w-5 sm:h-5"
            fallbackIconClassName="w-4 h-4"
          />

          <div className="flex-1 min-w-0 py-1">
            <h3
              className={`text-sm sm:text-base font-medium line-clamp-3 mb-1.5 transition-colors leading-snug ${
                isCurrentEpisode
                  ? "text-action-primary-bg"
                  : isFinished
                    ? "text-text-muted line-through decoration-status-success-fg/40"
                    : "text-text-primary group-hover:text-action-primary-bg/80"
              }`}
              title={episode.title}
            >
              {episode.title}
              {isOffline && (
                <CloudOff className="inline-block w-3 h-3 ml-1.5 text-status-success-fg" />
              )}
            </h3>
            <div className="flex flex-wrap items-center gap-x-3 sm:gap-x-4 gap-y-1 text-[10px] font-mono text-text-muted uppercase tracking-wider">
              {episode.published_at && (
                <span className="flex items-center gap-1.5">
                  <Clock className="w-3 h-3 text-text-muted/40" />
                  {formatDate(episode.published_at)}
                </span>
              )}
              {episode.duration_seconds && (
                <span className="flex items-center gap-1.5">
                  <span className="w-1 h-1 rounded-full bg-text-muted/40" />
                  {formatDuration(episode.duration_seconds)}
                </span>
              )}
              {(episode.file_size ?? 0) > 0 && (
                <span className="flex items-center gap-1.5">
                  <span className="w-1 h-1 rounded-full bg-text-muted/40" />
                  {formatFileSize(episode.file_size)}
                </span>
              )}
              {episode.chapters && episode.chapters.length > 0 && (
                <span className="text-action-primary-bg">
                  {episode.chapters.length} CH
                </span>
              )}
              <span
                className={`flex items-center gap-1.5 px-2 py-0.5 rounded-md border ${transcriptBadgeMeta.className}`}
              >
                {transcriptStatusIconKind === "loader" ? (
                  <Loader2 className="w-3 h-3 animate-spin" />
                ) : transcriptStatusIconKind === "alert" ? (
                  <AlertCircle className="w-3 h-3" />
                ) : transcriptStatusIconKind === "check" ? (
                  <CheckCircle2 className="w-3 h-3" />
                ) : (
                  <MinusCircle className="w-3 h-3" />
                )}
                {transcriptBadgeMeta.label}
              </span>
              {showTranscriptActionHint && (
                <span className="inline-flex items-center rounded-md border border-action-primary-bg/20 bg-action-primary-bg/10 px-2 py-0.5 text-[10px] font-medium normal-case tracking-normal text-action-primary-bg">
                  Tap to open. Press and hold to retranscribe.
                </span>
              )}
              {(() => {
                if (isFinished) {
                  return null;
                }
                if (position > 0) {
                  return (
                    <span className="text-action-primary-bg ml-auto">
                      {progressPercent}% COMPLETE
                    </span>
                  );
                }
                return null;
              })()}
            </div>
          </div>

          <div className="hidden sm:flex items-center gap-1">
            <button
              onClick={(e: MouseEvent<HTMLButtonElement>) => {
                e.stopPropagation();
                onToggleFavorite();
              }}
              disabled={isFavoriteLoading}
              className={`flex-shrink-0 p-3 rounded-xl transition-colors border border-transparent ${
                isFavorite
                  ? "text-status-error-fg hover:bg-status-error-fg/10 hover:border-status-error-fg/30"
                  : "text-text-muted hover:text-status-error-fg hover:bg-status-error-fg/10 hover:border-status-error-fg/20"
              }`}
              title={isFavorite ? "Remove from favorites" : "Add to favorites"}
            >
              <Heart
                className="w-5 h-5"
                fill={isFavorite ? "currentColor" : "none"}
              />
            </button>
            <button
              onClick={(e: MouseEvent<HTMLButtonElement>) => {
                e.stopPropagation();
                onOpenPlaylist();
              }}
              className="flex-shrink-0 p-3 text-text-muted hover:text-action-primary-bg hover:bg-action-primary-bg/10 rounded-xl transition-colors border border-transparent hover:border-action-primary-bg/20"
              title="Add to playlist"
            >
              <ListPlus className="w-5 h-5" />
            </button>
            {!isDownloading && !isDownloadError && intensiveListeningButton}
            {downloadButton}
          </div>
        </div>
      </EpisodeSwipeCard>
    </div>
  );
}
