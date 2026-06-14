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

const createSourceLoadingSkeleton = (label: string): ComponentType => {
  const LoadingSkeleton = () => <NavSourceCardsLoadingSkeleton label={label} />;
  LoadingSkeleton.displayName = `${label.replace(/\s+/g, "")}Skeleton`;
  return LoadingSkeleton;
};

const ReadingSourcesLoadingSkeleton = createSourceLoadingSkeleton(
  "Loading reading sources",
);
const AudiobookSourcesLoadingSkeleton = createSourceLoadingSkeleton(
  "Loading audiobook sources",
);
const VisualReadingSourcesLoadingSkeleton = createSourceLoadingSkeleton(
  "Loading visual reading sources",
);

function podcastSourcesTransitionSkeleton() {
  return (
    <div
      role="status"
      aria-live="polite"
      aria-label="Opening podcast sources"
      className="rounded-2xl border border-border-default bg-surface-card/95 p-5 shadow-card backdrop-blur-xl sm:max-w-md"
    >
      <span className="sr-only">Opening podcast sources</span>
      <p className="text-sm font-semibold text-text-primary">
        Opening Podcast Sources
      </p>
      <p className="mt-1 text-sm text-text-muted">
        Preparing the podcast workspace...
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
  LoadingSkeleton: podcastSourcesTransitionSkeleton,
};

export const collectionRenderers: Record<CollectionId, CollectionRenderer> = {
  reading: readingCollectionRenderer,
  audiobook: audiobookCollectionRenderer,
  "visual-reading": visualReadingCollectionRenderer,
  podcast: podcastCollectionRenderer,
};
