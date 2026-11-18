import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import type {
  PodcastCurrentListItem,
  PodcastCurrentListResponse,
} from "@lumoralingo/api";

import { PodcastCurrentListModal } from "../../features/podcast/PodcastCurrentListModal";

const meta = {
  title: "Components/Mobile/Podcast Current List Modal",
  parameters: {
    theme: "light",
    docs: {
      description: {
        component:
          "Close the sheet and reopen to replay its initial state. Loading stays pending; after closing, Open loaded list supplies local rows. The error remains visible until Try Again loads the local playlist. No playback or API services run.",
      },
    },
  },
};

export default meta;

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
  current_episode: makeItem(
    502,
    "Current episode: Reduced vowels in fast speech",
  ),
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

type Scenario = "playlist" | "channel" | "loading" | "error" | "single";

function CurrentListFixture({ scenario }: { scenario: Scenario }) {
  const [visible, setVisible] = useState(true);
  const [revision, setRevision] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const [selection, setSelection] = useState<string | null>(null);
  const list =
    scenario === "channel"
      ? channelList
      : scenario === "single"
        ? emptyList
        : playlistList;
  const loadCurrentList = useMemo(() => {
    let failed = false;
    return async () => {
      if (scenario === "loading" && !loaded) {
        return new Promise<PodcastCurrentListResponse>(() => {});
      }
      if (scenario === "error" && !failed) {
        failed = true;
        throw new Error("Unable to load the current podcast list.");
      }
      return list;
    };
    // Each explicit replay starts a new local request sequence.
  }, [scenario, list, loaded, revision]);

  return (
    <View className="gap-3">
      {visible ? (
        <PodcastCurrentListModal
          key={revision}
          visible
          currentEpisodeId={list.current_episode_id}
          loadCurrentList={loadCurrentList}
          onClose={() => setVisible(false)}
          onSelectItem={(item) => setSelection(item.episode.title)}
        />
      ) : (
        <View className="gap-3">
          <Pressable
            accessibilityRole="button"
            className="self-start rounded-xl bg-action-primary-bg px-4 py-3"
            onPress={() => {
              setLoaded(false);
              setSelection(null);
              setRevision((value) => value + 1);
              setVisible(true);
            }}
          >
            <Text className="text-action-primary-fg text-sm font-semibold">
              Reopen current list
            </Text>
          </Pressable>
          {scenario === "loading" ? (
            <Pressable
              accessibilityRole="button"
              className="self-start rounded-xl bg-surface-raised px-4 py-3"
              onPress={() => {
                setLoaded(true);
                setVisible(true);
              }}
            >
              <Text className="text-text-primary text-sm font-semibold">
                Open loaded list
              </Text>
            </Pressable>
          ) : null}
        </View>
      )}
      {selection ? (
        <Text className="text-text-secondary text-sm">
          Preview selected: {selection}
        </Text>
      ) : null}
    </View>
  );
}

export const PlaylistSource = {
  render: () => <CurrentListFixture scenario="playlist" />,
};
export const ChannelSource = {
  render: () => <CurrentListFixture scenario="channel" />,
};
export const LoadingState = {
  render: () => <CurrentListFixture scenario="loading" />,
};
export const ErrorState = {
  render: () => <CurrentListFixture scenario="error" />,
};
export const EmptySingleEpisode = {
  render: () => <CurrentListFixture scenario="single" />,
};

export const PlaylistSourceDark = {
  ...PlaylistSource,
  parameters: { theme: "dark" },
};
export const ChannelSourceDark = {
  ...ChannelSource,
  parameters: { theme: "dark" },
};
export const LoadingStateDark = {
  ...LoadingState,
  parameters: { theme: "dark" },
};
export const ErrorStateDark = {
  ...ErrorState,
  parameters: { theme: "dark" },
};
export const EmptySingleEpisodeDark = {
  ...EmptySingleEpisode,
  parameters: { theme: "dark" },
};
