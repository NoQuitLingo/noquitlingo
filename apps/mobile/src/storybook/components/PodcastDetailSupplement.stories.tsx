import { Text, View } from "react-native";
import type { PodcastEpisode } from "@noquitlingo/api";

import { PodcastEpisodeRow } from "../../components/podcast/PodcastDetailView";
import { SurfaceCard } from "../../components/ui";

const meta = {
  title: "Components/Mobile/Podcast Detail Supplement",
};

export default meta;

const noop = () => {};
const localArtworkDataUri =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/l7T7NwAAAABJRU5ErkJggg==";

const baseEpisode = {
  id: 4201,
  feed_id: 77,
  title: "How to Notice Connected Speech",
  description:
    "A short lesson about hearing weak forms, pauses, and context clues.",
  audio_url: "https://example.invalid/audio/storybook-connected-speech.mp3",
  published_at: "2026-05-31T10:00:00Z",
  duration_seconds: 600,
  position_seconds: 0,
  progress_percent: 0,
  is_finished: false,
  transcript_status: "completed",
  image_url: localArtworkDataUri,
  guid: "storybook-connected-speech",
} as PodcastEpisode;

const makeEpisode = (overrides: Partial<PodcastEpisode>): PodcastEpisode =>
  ({ ...baseEpisode, ...overrides }) as PodcastEpisode;

export const EpisodeRowPlaybackStates = {
  render: () => (
    <SurfaceCard variant="default" className="gap-3 p-0 py-4">
      <Text className="px-4 text-text-primary text-base font-bold">
        Playback, progress, transcript, and favorite actions
      </Text>
      <PodcastEpisodeRow
        item={makeEpisode({
          id: 4201,
          position_seconds: 210,
          progress_percent: 35,
        })}
        feedImageUrl={localArtworkDataUri}
        transcriptStatus="completed"
        isCurrentEpisode
        isCurrentEpisodePlaying
        isCurrentEpisodeBuffering={false}
        currentPositionSeconds={210}
        currentDurationSeconds={600}
        isOffline={false}
        isFavorite
        isFavoriteLoading={false}
        onPlayEpisode={noop}
        onIntensiveEpisode={noop}
        onToggleFavorite={noop}
        onAddToPlaylist={noop}
      />
      <PodcastEpisodeRow
        item={makeEpisode({
          id: 4202,
          title: "Finished Episode With Transcript",
          is_finished: true,
          progress_percent: 100,
        })}
        feedImageUrl={localArtworkDataUri}
        transcriptStatus="completed"
        isCurrentEpisode={false}
        isCurrentEpisodePlaying={false}
        isCurrentEpisodeBuffering={false}
        isOffline
        isFavorite={false}
        isFavoriteLoading={false}
        onPlayEpisode={noop}
        onIntensiveEpisode={noop}
        onToggleFavorite={noop}
        onAddToPlaylist={noop}
      />
    </SurfaceCard>
  ),
};

export const EpisodeRowDownloadAndTranscriptStates = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="default" className="gap-3 p-0 py-4">
        <Text className="px-4 text-text-primary text-base font-bold">
          Downloading and transcribing
        </Text>
        <PodcastEpisodeRow
          item={makeEpisode({
            id: 4203,
            title: "Downloading Episode While Transcript Runs",
            transcript_status: "processing",
          })}
          feedImageUrl={localArtworkDataUri}
          transcriptStatus="processing"
          isCurrentEpisode={false}
          isCurrentEpisodePlaying={false}
          isCurrentEpisodeBuffering={false}
          isOffline={false}
          activeDownload={{ status: "downloading", progress: 0.62 }}
          isFavorite={false}
          isFavoriteLoading={false}
          onPlayEpisode={noop}
          onIntensiveEpisode={noop}
          onToggleFavorite={noop}
          onAddToPlaylist={noop}
        />
      </SurfaceCard>

      <SurfaceCard variant="subtle" className="gap-3 p-0 py-4">
        <Text className="px-4 text-text-primary text-base font-bold">
          Failed transcript and failed download
        </Text>
        <PodcastEpisodeRow
          item={makeEpisode({
            id: 4204,
            title: "Needs Retry After Offline Download Failure",
            transcript_status: "failed",
          })}
          feedImageUrl={undefined}
          transcriptStatus="failed"
          isCurrentEpisode={false}
          isCurrentEpisodePlaying={false}
          isCurrentEpisodeBuffering={false}
          isOffline={false}
          activeDownload={{ status: "error", progress: 0.18 }}
          isFavorite={false}
          isFavoriteLoading={false}
          onPlayEpisode={noop}
          onIntensiveEpisode={noop}
          onToggleFavorite={noop}
          onAddToPlaylist={noop}
        />
      </SurfaceCard>
    </View>
  ),
};
