/**
 * Podcast Search View - Discover podcasts or open a publisher RSS feed.
 */

import { useNavigate, useSearchParams } from "react-router-dom";
import type { PodcastDiscoveryEntry } from "@noquitlingo/api";
import { useI18n } from "@noquitlingo/i18n/react";
import * as podcastApi from "../../api/podcast";
import PodcastLayout from "../../components/podcast/PodcastLayout";
import PodcastChannelDiscovery from "../../components/podcast/PodcastChannelDiscovery";
import { useToast } from "../../components/ui";

export default function PodcastSearchView() {
  const { t } = useI18n();
  const [searchParams, setSearchParams] = useSearchParams();
  const { addToast } = useToast();
  const navigate = useNavigate();

  async function openFeedFromRss(rssUrl: string, feedTitle?: string) {
    const result = await podcastApi.previewPodcast(rssUrl);
    navigate(`/podcast/feed/${result.feed.id}`, {
      state: { feedTitle: result.feed.title || feedTitle },
    });
  }

  async function handlePreview(podcast: PodcastDiscoveryEntry) {
    if (!podcast.rss_url) {
      throw new Error("This podcast doesn't provide a feed link.");
    }
    await openFeedFromRss(podcast.rss_url, podcast.title);
  }

  return (
    <PodcastLayout title={t("podcast:tabs.search")}>
      <PodcastChannelDiscovery
        initialQuery={searchParams.get("q") || ""}
        onQuerySubmit={(query) => {
          if (query) {
            setSearchParams({ q: query });
          } else {
            setSearchParams({});
          }
        }}
        onNotify={(message, type) => addToast(message, type)}
        onPreview={handlePreview}
        onFeedUrlSubmit={openFeedFromRss}
      />
    </PodcastLayout>
  );
}
