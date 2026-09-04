import { useI18n } from "@lumoralingo/i18n/react";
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
  const { locale, t } = useI18n();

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
        title: t("navigation:dashboard.source.podcastHubTitle"),
        subtitle: t("navigation:dashboard.source.podcastHubSubtitle"),
        summary: t("navigation:dashboard.source.podcastHubSummary"),
        stat: t("navigation:dashboard.source.podcastHubAction"),
        coverGlyph: "PH",
        coverTone: withTone(0),
      },
    ],
    [locale, t],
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
