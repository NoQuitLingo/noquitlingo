import { useEffect, useMemo } from "react";

import { podcastCollectionRenderer } from "./collectionRenderers";
import { CollectionSourceGrid } from "./CollectionSourceGrid";
import { withTone } from "./coverCard";
import type { SourceCard } from "./types";

export function PodcastCollectionPanel({
  collectionDescription,
  collectionTitle,
  onBack,
  onOpenPodcastHub,
  onOpenSource,
}: {
  collectionDescription?: string;
  collectionTitle: string;
  onBack: () => void;
  onOpenPodcastHub: () => void;
  onOpenSource: (source: SourceCard) => void;
}) {
  useEffect(() => {
    onOpenPodcastHub();
  }, [onOpenPodcastHub]);

  const sources = useMemo<SourceCard[]>(
    () => [
      {
        id: "podcast:hub",
        sourceType: "podcast",
        itemId: "hub",
        collectionId: "podcast",
        title: "Podcast Hub",
        subtitle: "Library / Discover / Downloads",
        summary: "Enter the full podcast workspace with all features.",
        stat: "Open podcast workspace",
        coverGlyph: "PH",
        coverTone: withTone(0),
      },
    ],
    [],
  );

  return (
    <CollectionSourceGrid
      collectionDescription={collectionDescription}
      collectionTitle={collectionTitle}
      error={null}
      loading={false}
      onBack={onBack}
      onOpenSource={onOpenSource}
      onRetry={onOpenPodcastHub}
      renderer={podcastCollectionRenderer}
      sources={sources}
      sourcesLoaded={true}
    />
  );
}
