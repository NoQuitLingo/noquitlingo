import type { MouseEvent, ReactNode, Ref } from "react";
import type { MessageDescriptor } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  CheckCheck,
  Heart,
  ListPlus,
  Loader2,
} from "lucide-react";
import PodcastCoverPlayButton from "../../components/podcast/PodcastCoverPlayButton";
import EpisodeSwipeCard from "../../components/podcast/EpisodeSwipeCard";
import {
  PODCAST_EPISODE_ACTION_BUTTON_CLASS,
  PODCAST_EPISODE_ACTION_ICON_CLASS,
  PODCAST_EPISODE_COVER_FALLBACK_ICON_CLASS,
  PODCAST_EPISODE_COVER_ICON_CLASS,
  PODCAST_EPISODE_COVER_SIZE_CLASS,
  PODCAST_EPISODE_CURRENT_CARD_CLASS,
  PODCAST_EPISODE_FINISHED_CARD_CLASS,
  PODCAST_EPISODE_IDLE_CARD_CLASS,
  PODCAST_EPISODE_ROW_CONTENT_CLASS,
} from "../../components/podcast/podcastEpisodeListStyles";
import type { SwipeAction } from "../../components/podcast/episodeSwipeShared";
import type { TranscriptIconKind } from "../../components/podcast/transcriptStatus";
import {
  formatDate,
  formatDuration,
  formatFileSize,
} from "./podcastFeedFormat";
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
  isResolving?: boolean;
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
  showTranscriptBadge?: boolean;
  transcriptStatusIconKind: TranscriptIconKind;
  transcriptBadgeMeta: { label: MessageDescriptor; className: string };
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
  isResolving = false,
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
  showTranscriptBadge,
  transcriptStatusIconKind,
  transcriptBadgeMeta,
  onPlay,
  onToggleFavorite,
  onOpenPlaylist,
  intensiveListeningButton,
  downloadButton,
}: PodcastEpisodeListItemProps) {
  const { formatMessage, formatter, t } = useI18n();
  const episodeImageSource =
    cleanOptionalString(episode.artwork?.image_url) ||
    cleanOptionalString(episode.image_url);
  const feedImageSource =
    cleanOptionalString(feedImageSourceUrl) ||
    cleanOptionalString(feedImageUrl);
  const usesFeedImage = Boolean(
    episodeImageSource &&
    feedImageSource &&
    episodeImageSource === feedImageSource,
  );
  const imageUrl =
    (usesFeedImage
      ? resolveListCoverImageUrl({ image_url: feedImageUrl })
      : undefined) ||
    resolveListCoverImageUrl(episode) ||
    resolveListCoverImageUrl({ image_url: feedImageUrl });
  const shouldShowTranscriptBadge =
    showTranscriptBadge ?? transcriptStatusIconKind !== "minus";

  return (
    <div ref={itemRef}>
      <EpisodeSwipeCard
        episodeId={episode.id}
        actions={mobileActions}
        expandedId={swipedEpisodeId}
        onExpandedChange={onSwipedEpisodeChange}
        showSwipeHint={showSwipeHint}
        swipeHintText={t("podcast:actions.swipeForActions")}
        className={`${
          isCurrentEpisode
            ? PODCAST_EPISODE_CURRENT_CARD_CLASS
            : isFinished
              ? PODCAST_EPISODE_FINISHED_CARD_CLASS
              : PODCAST_EPISODE_IDLE_CARD_CLASS
        } border sm:rounded-lg`}
      >
        <div className={PODCAST_EPISODE_ROW_CONTENT_CLASS}>
          <PodcastCoverPlayButton
            imageUrl={imageUrl}
            isCurrent={isCurrentEpisode}
            isPlaying={isCurrentEpisode && isPlaying}
            isLoading={isResolving || (isCurrentEpisode && isLoading)}
            isFinished={isFinished}
            onClick={onPlay}
            sizeClassName={PODCAST_EPISODE_COVER_SIZE_CLASS}
            iconClassName={PODCAST_EPISODE_COVER_ICON_CLASS}
            fallbackIconClassName={PODCAST_EPISODE_COVER_FALLBACK_ICON_CLASS}
          />

          <div className="flex-1 min-w-0 py-1">
            <h3
              className={`mb-1.5 line-clamp-2 text-sm font-medium leading-snug transition-colors sm:text-base ${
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
                <CheckCheck
                  aria-hidden="true"
                  className="ms-1.5 inline-block h-3 w-3 text-status-success-fg"
                />
              )}
            </h3>
            <div className="flex flex-wrap items-center gap-x-3 sm:gap-x-4 gap-y-1 text-[10px] font-mono text-text-muted uppercase tracking-wider">
              {episode.published_at && (
                <span className="flex items-center gap-1.5">
                  <Clock className="w-3 h-3 text-text-muted/40" />
                  {formatDate(episode.published_at, formatter)}
                </span>
              )}
              {episode.duration_seconds && (
                <span className="flex items-center gap-1.5">
                  <span className="w-1 h-1 rounded-full bg-text-muted/40" />
                  {formatDuration(episode.duration_seconds, formatter)}
                </span>
              )}
              {(episode.file_size ?? 0) > 0 && (
                <span className="flex items-center gap-1.5">
                  <span className="w-1 h-1 rounded-full bg-text-muted/40" />
                  {formatFileSize(episode.file_size, formatter)}
                </span>
              )}
              {episode.chapters && episode.chapters.length > 0 && (
                <span className="text-action-primary-bg">
                  {t("podcast:feed.episodeState.chapterShort", {
                    formattedCount: formatter.formatNumber(
                      episode.chapters.length,
                    ),
                  })}
                </span>
              )}
              {shouldShowTranscriptBadge && (
                <span
                  className={`flex items-center gap-1.5 px-2 py-0.5 rounded-md border ${transcriptBadgeMeta.className}`}
                >
                  {transcriptStatusIconKind === "loader" ? (
                    <Loader2 className="w-3 h-3 animate-spin" />
                  ) : transcriptStatusIconKind === "alert" ? (
                    <AlertCircle className="w-3 h-3" />
                  ) : (
                    <CheckCircle2 className="w-3 h-3" />
                  )}
                  {formatMessage(transcriptBadgeMeta.label)}
                </span>
              )}
              {showTranscriptActionHint && (
                <span className="inline-flex items-center rounded-md border border-action-primary-bg/20 bg-action-primary-bg/10 px-2 py-0.5 text-[10px] font-medium normal-case tracking-normal text-action-primary-bg">
                  {t("podcast:feed.transcript.readyLongPressHint")}
                </span>
              )}
              {(() => {
                if (isFinished) {
                  return null;
                }
                if (position > 0) {
                  return (
                    <span className="text-action-primary-bg ms-auto">
                      {t("podcast:feed.episodeState.progress", {
                        progress: formatter.formatNumber(
                          progressPercent / 100,
                          {
                            style: "percent",
                            maximumFractionDigits: 0,
                          },
                        ),
                      })}
                    </span>
                  );
                }
                return null;
              })()}
            </div>
          </div>

          <div className="hidden items-center gap-1 sm:flex">
            <button
              onClick={(e: MouseEvent<HTMLButtonElement>) => {
                e.stopPropagation();
                onToggleFavorite();
              }}
              disabled={isFavoriteLoading}
              className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} ${
                isFavorite
                  ? "text-status-error-fg hover:bg-status-error-fg/10 hover:border-status-error-fg/30"
                  : "text-text-muted hover:text-status-error-fg hover:bg-status-error-fg/10 hover:border-status-error-fg/20"
              }`}
              title={t(
                isFavorite
                  ? "podcast:actions.removeFromFavorites"
                  : "podcast:actions.addToFavorites",
              )}
            >
              <Heart
                className={PODCAST_EPISODE_ACTION_ICON_CLASS}
                fill={isFavorite ? "currentColor" : "none"}
              />
            </button>
            <button
              onClick={(e: MouseEvent<HTMLButtonElement>) => {
                e.stopPropagation();
                onOpenPlaylist();
              }}
              className={`${PODCAST_EPISODE_ACTION_BUTTON_CLASS} text-text-muted hover:border-action-primary-bg/20 hover:bg-action-primary-bg/10 hover:text-action-primary-bg`}
              title={t("podcast:actions.addEpisodeToPlaylist")}
            >
              <ListPlus className={PODCAST_EPISODE_ACTION_ICON_CLASS} />
            </button>
            {!isDownloading && !isDownloadError && intensiveListeningButton}
            {downloadButton}
          </div>
        </div>
      </EpisodeSwipeCard>
    </div>
  );
}
