/**
 * Podcast Search View - Search and subscribe to podcasts via iTunes.
 */

import { useNavigate, useSearchParams } from "react-router-dom";
import * as podcastApi from "../../api/podcast";
import PodcastLayout from "../../components/podcast/PodcastLayout";
import PodcastChannelDiscovery from "../../components/podcast/PodcastChannelDiscovery";
import { useToast } from "../../components/ui";

interface PodcastPreviewItem {
  itunes_id: number;
  title: string;
  rss_url?: string;
}

interface PreviewResponse {
  feed: {
    id: number;
  };
}

export default function PodcastSearchView() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { addToast } = useToast();
  const navigate = useNavigate();

  async function handlePreview(podcast: PodcastPreviewItem) {
    if (!podcast.rss_url) {
      throw new Error("Cannot preview this podcast (missing RSS)");
    }

    const result = (await podcastApi.previewPodcast(
      podcast.rss_url,
    )) as PreviewResponse;
    navigate(`/podcast/feed/${result.feed.id}`, {
      state: { feedTitle: podcast.title },
    });
  }

  return (
    <PodcastLayout title="Search">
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
      />
    </PodcastLayout>
  );
}
