import type {
  PodcastCurrentListItem,
  PodcastCurrentListResponse,
} from "@lumoralingo/api";

import { PodcastCurrentListModal } from "../../features/podcast/PodcastCurrentListModal";

const meta = {
  title: "Components/Mobile/Podcast Current List Modal",
};

export default meta;

const noop = () => {};
const asyncNoop = async () => {};

function makeItem(id: number, title: string, feedTitle = "Clear Speech Lab") {
  return {
    episode: {
      id,
      guid: `fixture-guid-${id}`,
      title,
      audio_url: `https://example.test/audio/${id}.mp3`,
      transcript_status: "none",
      duration_seconds: 1200 + id,
      position_seconds: 0,
      is_finished: false,
    },
    feed: {
      id: 50,
      title: feedTitle,
      rss_url: "https://example.test/feed.xml",
      image_url: null,
    },
  } satisfies PodcastCurrentListItem;
}

const playlistList: PodcastCurrentListResponse = {
  source_type: "playlist",
  source_id: "daily-shadowing",
  source_name: "Daily Shadowing",
  order_mode: "ordered",
  current_episode_id: 502,
  current_episode: makeItem(502, "Current episode: Reduced vowels in fast speech"),
  upcoming: [makeItem(503, "Next episode: Linking final consonants")],
  items: [
    makeItem(501, "Warm-up: Listen for unstressed function words"),
    makeItem(502, "Current episode: Reduced vowels in fast speech"),
    makeItem(
      503,
      "A very long next episode title that should wrap or truncate without breaking the current list sheet layout",
      "Everyday Conversation Signals",
    ),
  ],
  is_complete: false,
};

const channelList: PodcastCurrentListResponse = {
  source_type: "channel",
  source_id: "50",
  source_name: "Clear Speech Lab",
  order_mode: "ordered",
  current_episode_id: 601,
  current_episode: makeItem(601, "Current channel episode"),
  upcoming: [
    makeItem(602, "Upcoming channel lesson"),
    makeItem(603, "Practice episode from the same feed"),
  ],
  is_complete: false,
};

const emptyList: PodcastCurrentListResponse = {
  source_type: "single",
  source_id: "701",
  source_name: "Single episode",
  order_mode: "ordered",
  current_episode_id: 701,
  current_episode: makeItem(701, "Standalone listening lesson"),
  upcoming: [],
  items: [],
  is_complete: true,
};

const loadPlaylistList = async () => playlistList;
const loadChannelList = async () => channelList;
const loadEmptyList = async () => emptyList;
const loadCurrentListForever = () => new Promise<PodcastCurrentListResponse>(() => {});
const loadCurrentListError = async () => {
  throw new Error("Unable to load the current podcast list.");
};

export const PlaylistSource = {
  render: () => (
    <PodcastCurrentListModal
      visible
      currentEpisodeId={502}
      loadCurrentList={loadPlaylistList}
      onClose={noop}
      onSelectItem={asyncNoop}
    />
  ),
};

export const ChannelSource = {
  render: () => (
    <PodcastCurrentListModal
      visible
      currentEpisodeId={601}
      loadCurrentList={loadChannelList}
      onClose={noop}
      onSelectItem={asyncNoop}
    />
  ),
};

export const LoadingState = {
  render: () => (
    <PodcastCurrentListModal
      visible
      currentEpisodeId={502}
      loadCurrentList={loadCurrentListForever}
      onClose={noop}
      onSelectItem={asyncNoop}
    />
  ),
};

export const ErrorState = {
  render: () => (
    <PodcastCurrentListModal
      visible
      currentEpisodeId={502}
      loadCurrentList={loadCurrentListError}
      onClose={noop}
      onSelectItem={asyncNoop}
    />
  ),
};

export const EmptySingleEpisode = {
  render: () => (
    <PodcastCurrentListModal
      visible
      currentEpisodeId={701}
      loadCurrentList={loadEmptyList}
      onClose={noop}
      onSelectItem={asyncNoop}
    />
  ),
};
