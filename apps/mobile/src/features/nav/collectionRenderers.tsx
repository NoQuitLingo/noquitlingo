import type { ReactNode } from "react";
import { Text, View } from "react-native";

import type { CollectionId, SourceCard } from "./navTypes";
import {
  AudiobookSourcesLoadingSkeleton,
  ReadingSourcesLoadingSkeleton,
  VisualReadingSourcesLoadingSkeleton,
} from "./components/NavHomeSkeleton";
import { useMobileTheme } from "../../theme/mobileThemeContext";

export type MobileSourceCardRendererProps = {
  imageAuthToken?: string | null;
  source: SourceCard;
  sourceCardWidth: number;
  resolveRenderCoverUri: (uri?: string) => string | undefined;
  onOpenSource: (source: SourceCard) => void;
};

export type MobileSourceCardRenderer = (
  props: MobileSourceCardRendererProps,
) => ReactNode;

export type MobileCollectionRenderer = {
  LoadingSkeleton: () => ReactNode;
  renderSourceCard?: MobileSourceCardRenderer;
};

function PodcastSourcesTransitionSkeleton() {
  const { nativeWindFallbacks } = useMobileTheme();
  return (
    <View
      accessibilityRole="progressbar"
      accessibilityLabel="Opening podcast sources"
      accessibilityState={{ busy: true }}
      className="rounded-2xl border border-border-default bg-surface-card px-4 py-4"
      style={nativeWindFallbacks.borderDefault}
    >
      <Text className="text-text-primary text-sm font-bold">
        Opening Podcast Sources
      </Text>
      <Text className="text-text-muted mt-1 text-xs leading-5">
        Preparing the podcast workspace...
      </Text>
    </View>
  );
}

export const readingCollectionRenderer: MobileCollectionRenderer = {
  LoadingSkeleton: ReadingSourcesLoadingSkeleton,
};

export const audiobookCollectionRenderer: MobileCollectionRenderer = {
  LoadingSkeleton: AudiobookSourcesLoadingSkeleton,
};

export const visualReadingCollectionRenderer: MobileCollectionRenderer = {
  LoadingSkeleton: VisualReadingSourcesLoadingSkeleton,
};

export const podcastCollectionRenderer: MobileCollectionRenderer = {
  LoadingSkeleton: PodcastSourcesTransitionSkeleton,
};

export const mobileCollectionRenderers: Record<
  CollectionId,
  MobileCollectionRenderer
> = {
  reading: readingCollectionRenderer,
  audiobook: audiobookCollectionRenderer,
  "visual-reading": visualReadingCollectionRenderer,
  podcast: podcastCollectionRenderer,
};
