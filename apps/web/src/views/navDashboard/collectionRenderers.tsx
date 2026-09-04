import type { MessageKey } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import type { ComponentType, ReactNode } from "react";

import { CoverCard } from "./coverCard";
import { NavSourceCardsLoadingSkeleton } from "./NavDashboardSkeleton";
import type { CollectionId, SourceCard } from "./types";

export type SourceCardRendererProps = {
  source: SourceCard;
  imagePriority?: "high";
};

export type CollectionRenderer = {
  LoadingSkeleton: ComponentType;
  renderSourceCard?: (props: SourceCardRendererProps) => ReactNode;
};

const createSourceLoadingSkeleton = (messageId: MessageKey): ComponentType => {
  const LoadingSkeleton = () => {
    const { t } = useI18n();
    return <NavSourceCardsLoadingSkeleton label={t(messageId)} />;
  };
  LoadingSkeleton.displayName = `SourceLoadingSkeleton:${messageId}`;
  return LoadingSkeleton;
};

const ReadingSourcesLoadingSkeleton = createSourceLoadingSkeleton(
  "navigation:dashboard.source.loadingReading",
);
const AudiobookSourcesLoadingSkeleton = createSourceLoadingSkeleton(
  "navigation:dashboard.source.loadingAudiobook",
);
const VisualReadingSourcesLoadingSkeleton = createSourceLoadingSkeleton(
  "navigation:dashboard.source.loadingVisualReading",
);

function PodcastSourcesTransitionSkeleton() {
  const { t } = useI18n();
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label={t("navigation:dashboard.openingPodcast.title")}
      className="rounded-2xl border border-border-default bg-surface-card/95 p-5 shadow-card backdrop-blur-xl sm:max-w-md"
    >
      <span className="sr-only">
        {t("navigation:dashboard.openingPodcast.title")}
      </span>
      <p className="text-sm font-semibold text-text-primary">
        {t("navigation:dashboard.openingPodcast.title")}
      </p>
      <p className="mt-1 text-sm text-text-muted">
        {t("navigation:dashboard.openingPodcast.message")}
      </p>
    </div>
  );
}

export const readingCollectionRenderer: CollectionRenderer = {
  LoadingSkeleton: ReadingSourcesLoadingSkeleton,
};

export const audiobookCollectionRenderer: CollectionRenderer = {
  LoadingSkeleton: AudiobookSourcesLoadingSkeleton,
  renderSourceCard: ({ source, imagePriority }) => (
    <CoverCard item={source} imagePriority={imagePriority} />
  ),
};

export const visualReadingCollectionRenderer: CollectionRenderer = {
  LoadingSkeleton: VisualReadingSourcesLoadingSkeleton,
  renderSourceCard: ({ source, imagePriority }) => (
    <CoverCard item={source} imagePriority={imagePriority} />
  ),
};

export const podcastCollectionRenderer: CollectionRenderer = {
  LoadingSkeleton: PodcastSourcesTransitionSkeleton,
};

export const collectionRenderers: Record<CollectionId, CollectionRenderer> = {
  reading: readingCollectionRenderer,
  audiobook: audiobookCollectionRenderer,
  "visual-reading": visualReadingCollectionRenderer,
  podcast: podcastCollectionRenderer,
};
