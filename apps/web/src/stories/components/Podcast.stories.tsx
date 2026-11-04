import { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import { expect, userEvent, waitFor, within } from "storybook/test";
import { ForwardChevronIcon } from "../../components/ui/DirectionalIcons";
import { ChevronDown, Download, Heart, ListPlus } from "lucide-react";
import type { PodcastDiscoveryEntry } from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";

import EpisodeSwipeCard from "../../components/podcast/EpisodeSwipeCard";
import PodcastCoverPlayButton from "../../components/podcast/PodcastCoverPlayButton";
import PodcastChannelDiscovery from "../../components/podcast/PodcastChannelDiscovery";
import {
  CurrentPodcastListPanel,
  PlayerBarSurface,
  type PlayerBarSurfaceProps,
} from "../../components/podcast/PlayerBar";
import PodcastEpisodeListItem from "../../views/podcast/PodcastEpisodeListItem";
import type { PodcastCurrentListItem } from "../../api/podcast";
import { StorySection } from "../storybook-layout";
import { Button, ToastProvider, useToast } from "../../components/ui";

const meta = {
  title: "Components/Web/Podcast",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};
const asyncNoop = async () => {};

const podcastArtwork = new URL("/lumoralingo-icon-bubble.svg", import.meta.url)
  .href;

const fixtureEpisode = {
  id: 501,
  title: "How native speakers reduce words without losing meaning",
  audio_url: "blob:fixture-episode",
  image_url: podcastArtwork,
  duration_seconds: 1980,
};

const fixtureFeed = {
  id: 50,
  title: "Clear Speech Lab",
  image_url: podcastArtwork,
};

const currentListItems: PodcastCurrentListItem[] = [
  {
    episode: {
      id: 500,
      title: "Warm-up: Hearing weak forms before the main idea",
      audio_url: "blob:fixture-episode-500",
      image_url: podcastArtwork,
      duration_seconds: 960,
    },
    feed: fixtureFeed,
  },
  {
    episode: fixtureEpisode,
    feed: fixtureFeed,
  },
  {
    episode: {
      id: 502,
      title: "Practice: Linking final consonants into vowel sounds",
      audio_url: "blob:fixture-episode-502",
      image_url: podcastArtwork,
      duration_seconds: 1440,
    },
    feed: fixtureFeed,
  },
  {
    episode: {
      id: 503,
      title:
        "Long-title stress test for a playlist episode that should truncate cleanly in the current list panel",
      audio_url: "blob:fixture-episode-503",
      image_url: podcastArtwork,
      duration_seconds: 1200,
    },
    feed: {
      id: 51,
      title: "Everyday Conversation Signals With A Longer Feed Name",
      image_url: podcastArtwork,
    },
  },
];

const favoriteGroups = [
  {
    id: 50,
    title: "Clear Speech Lab",
    count: 4,
    collapsed: false,
    episodes: [
      "Weak forms inside everyday questions",
      "Shadowing: final consonants and linking",
    ],
  },
  {
    id: 51,
    title: "WorkLife English",
    count: 3,
    collapsed: true,
    episodes: ["Collapsed group hidden episode"],
  },
];

function PodcastFavoriteGroupedRowsFixture() {
  const [collapsedGroups, setCollapsedGroups] = useState(
    () =>
      new Set(
        favoriteGroups
          .filter((group) => group.collapsed)
          .map((group) => group.id),
      ),
  );

  return (
    <div className="space-y-3 rounded-2xl border border-border bg-surface-canvas p-4">
      {favoriteGroups.map((group) => {
        const collapsed = collapsedGroups.has(group.id);
        return (
          <div key={group.id} className="space-y-2">
            <button
              type="button"
              aria-expanded={!collapsed}
              onClick={() =>
                setCollapsedGroups((current) => {
                  const next = new Set(current);
                  if (next.has(group.id)) next.delete(group.id);
                  else next.add(group.id);
                  return next;
                })
              }
              className="flex w-full items-center justify-between gap-3 rounded-xl border border-border bg-surface-card/95 px-4 py-3 text-start text-sm text-text-primary transition hover:bg-surface-raisedHover"
            >
              <span className="min-w-0 flex items-center gap-2">
                {collapsed ? (
                  <ForwardChevronIcon className="h-4 w-4 shrink-0 text-text-secondary" />
                ) : (
                  <ChevronDown className="h-4 w-4 shrink-0 text-text-secondary" />
                )}
                <span className="truncate">{group.title}</span>
              </span>
              <span className="shrink-0 text-xs text-text-secondary">
                {group.count} favorites
              </span>
            </button>
            {!collapsed
              ? group.episodes.map((title) => (
                  <div
                    key={title}
                    className="rounded-xl border border-border bg-surface-card px-4 py-3 text-sm text-text-secondary"
                  >
                    {title}
                  </div>
                ))
              : null}
          </div>
        );
      })}
    </div>
  );
}

const basePlayerBarProps: PlayerBarSurfaceProps = {
  pathname: "/podcast/feed/50",
  currentEpisode: fixtureEpisode,
  currentFeed: fixtureFeed,
  isPlaying: true,
  isLoading: false,
  playbackPhase: "playing",
  currentTime: 742,
  duration: 1980,
  playbackRate: 1.25,
  liveCaptions: {
    status: "idle",
    partialText: "",
    recentSegments: [],
    isAvailable: true,
  },
  togglePlayPause: noop,
  skip: noop,
  seek: noop,
  stop: asyncNoop,
  setPlaybackRate: noop,
  startLiveCaptions: asyncNoop,
  stopLiveCaptions: asyncNoop,
};

const searchChannelFixtures: PodcastDiscoveryEntry[] = [
  {
    itunes_id: 1001,
    title: "Clear Speech Daily",
    author: "Lumora Studio",
    genre: "Education",
    episode_count: 214,
    rss_url: "https://example.test/clear-speech.xml",
    artwork_url: podcastArtwork,
    categories: [{ slug: "education", name: "Education" }],
    is_subscribed: false,
  },
  {
    itunes_id: 1002,
    title: "Workplace English Signals",
    author: "Maya Chen",
    genre: "Language Learning",
    episode_count: 88,
    rss_url: "https://example.test/workplace.xml",
    artwork_url: podcastArtwork,
    categories: [{ slug: "education", name: "Education" }],
    is_subscribed: false,
  },
  {
    itunes_id: 1003,
    title: "Slow News, Real Phrases",
    author: "Northstar Audio",
    genre: "News",
    episode_count: 146,
    rss_url: "https://example.test/slow-news.xml",
    categories: [{ slug: "news", name: "News" }],
    is_subscribed: true,
  },
  {
    itunes_id: 1004,
    title: "Tiny Grammar Fixes",
    author: "Ava Brooks",
    genre: "Education",
    episode_count: 52,
    rss_url: "https://example.test/grammar.xml",
    categories: [{ slug: "education", name: "Education" }],
    is_subscribed: false,
  },
];

const trendingChannelFixtures: PodcastDiscoveryEntry[] =
  searchChannelFixtures.map((channel, index) =>
    index === 0
      ? {
          ...channel,
          artwork: {
            thumbnail_url: podcastArtwork,
            image_url: channel.artwork_url ?? null,
            version: "storybook-local",
          },
        }
      : channel,
  );

const discoveryApi = {
  getCategories: async () => [
    { slug: "education", id: "education", name: "Education" },
    { slug: "news", id: "news", name: "News" },
    { slug: "science", id: "science", name: "Science" },
  ],
  getTrendingPodcasts: async () => trendingChannelFixtures,
  searchPodcasts: async () => searchChannelFixtures.slice(0, 2),
  subscribeToPodcast: async () => ({ ok: true }),
};

type DiscoveryScenario =
  | "trending-loading"
  | "search-loading"
  | "trending-empty"
  | "search-empty"
  | "trending-failure"
  | "search-failure"
  | "categories-failure"
  | "feed-loading"
  | "feed-failure"
  | "subscription-loading"
  | "subscription-failure"
  | "preview-failure";

function createDiscoveryFixture(scenario: DiscoveryScenario) {
  let recovered = false;
  const pending: Array<() => void> = [];
  const respond = async <T,>(operation: string, value: T): Promise<T> => {
    if (!recovered && scenario === `${operation}-loading`) {
      return new Promise<T>((resolve) => pending.push(() => resolve(value)));
    }
    if (!recovered && scenario === `${operation}-failure`) {
      throw new Error("Storybook podcast request failed");
    }
    return value;
  };

  return {
    api: {
      ...discoveryApi,
      getCategories: async () =>
        respond("categories", await discoveryApi.getCategories()),
      getTrendingPodcasts: () =>
        respond(
          "trending",
          scenario === "trending-empty" && !recovered
            ? []
            : trendingChannelFixtures,
        ),
      searchPodcasts: () =>
        respond(
          "search",
          scenario === "search-empty" && !recovered
            ? []
            : searchChannelFixtures.slice(0, 2),
        ),
      subscribeToPodcast: () => respond("subscription", { ok: true }),
    },
    openFeed: () => respond("feed", undefined),
    preview: () => respond("preview", undefined),
    recover: () => {
      recovered = true;
      pending.splice(0).forEach((finish) => finish());
    },
  };
}

function DiscoverySession({
  scenario,
  onReset,
}: {
  scenario: DiscoveryScenario;
  onReset: () => void;
}) {
  const [fixture] = useState(() => createDiscoveryFixture(scenario));
  const [recovered, setRecovered] = useState(false);
  const [lastNotice, setLastNotice] = useState<{
    message: string;
    type: "success" | "error" | "info";
  } | null>(null);
  const { addToast } = useToast();
  const notify = (message: string, type: "success" | "error" | "info") => {
    setLastNotice({ message, type });
    // An actionable production toast stays mounted until explicitly dismissed.
    // The fixture action holds feedback for review without changing app timeouts.
    addToast(message, type, undefined, {
      label: "Reset preview",
      onClick: onReset,
    });
  };

  return (
    <div className="mx-auto max-w-5xl space-y-5 p-5 pb-48">
      <div className="flex flex-wrap gap-2" aria-label="Fixture controls">
        <Button variant="secondary" size="sm" onClick={onReset}>
          Reset preview
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={recovered}
          onClick={() => {
            fixture.recover();
            setRecovered(true);
          }}
        >
          Enable local recovery
        </Button>
        <Button
          variant="outline"
          size="sm"
          disabled={!lastNotice}
          onClick={() => {
            if (lastNotice) notify(lastNotice.message, lastNotice.type);
          }}
        >
          Replay feedback
        </Button>
      </div>
      <p className="text-sm text-text-secondary">
        Requests stay in the selected state until you enable local recovery.
        Then submit the search or select the channel action again. Pending
        requests finish immediately. Reset restores the original responses.
      </p>
      <PodcastChannelDiscovery
        key={scenario === "categories-failure" ? String(recovered) : undefined}
        api={fixture.api}
        initialQuery={
          scenario.startsWith("search-")
            ? "speech"
            : scenario.startsWith("feed-")
              ? "https://example.test/clear-speech.xml"
              : ""
        }
        onNotify={notify}
        onPreview={fixture.preview}
        onFeedUrlSubmit={fixture.openFeed}
      />
    </div>
  );
}

function ChannelDiscoveryFixture({
  scenario,
}: {
  scenario: DiscoveryScenario;
}) {
  const [revision, setRevision] = useState(0);
  return (
    <ToastProvider key={`${scenario}-${revision}`}>
      <DiscoverySession
        scenario={scenario}
        onReset={() => setRevision((current) => current + 1)}
      />
    </ToastProvider>
  );
}

export const CoverPlayButtonStates: Story = {
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6">
      <StorySection
        title="PodcastCoverPlayButton"
        description="Playback, loading, finished, fallback artwork, and download progress states."
      >
        <div className="flex flex-wrap gap-5">
          <PodcastCoverPlayButton
            isCurrent={false}
            isPlaying={false}
            onClick={noop}
          />
          <PodcastCoverPlayButton isCurrent isPlaying onClick={noop} />
          <PodcastCoverPlayButton
            isCurrent
            isPlaying={false}
            isLoading
            onClick={noop}
          />
          <PodcastCoverPlayButton
            isCurrent={false}
            isPlaying={false}
            isFinished
            onClick={noop}
          />
          <PodcastCoverPlayButton
            isCurrent={false}
            isPlaying={false}
            isDownloading
            downloadProgress={64}
            onClick={noop}
          />
        </div>
      </StorySection>
    </div>
  ),
};

function SwipeCardFixture() {
  const [expandedId, setExpandedId] = useState<number | string | null>(
    "episode-1",
  );

  return (
    <EpisodeSwipeCard
      episodeId="episode-1"
      expandedId={expandedId}
      onExpandedChange={setExpandedId}
      actions={[
        {
          icon: <Download className="h-4 w-4" />,
          onClick: noop,
          className: "bg-surface-raised text-text-primary border border-border",
          title: "Download",
        },
        {
          icon: <Heart className="h-4 w-4" />,
          onClick: noop,
          className:
            "bg-status-error-fg/15 text-status-error-fg border border-status-error-fg/30",
          title: "Favorite",
        },
        {
          icon: <ListPlus className="h-4 w-4" />,
          onClick: noop,
          className:
            "bg-action-primary-bg/15 text-action-primary-bg border border-action-primary-bg/30",
          title: "Playlist",
        },
      ]}
      className="max-w-md"
    >
      <div className="rounded-2xl border border-border bg-surface-card p-4 shadow-card">
        <div className="flex items-center gap-4">
          <PodcastCoverPlayButton
            isCurrent
            isPlaying={false}
            sizeClassName="h-16 w-16"
          />
          <div className="min-w-0 flex-1">
            <p className="font-semibold text-text-primary">
              Why spoken English feels fast
            </p>
            <p className="mt-1 text-sm text-text-secondary">
              Swipe rail is controlled open in this story to review mobile
              action density.
            </p>
          </div>
        </div>
      </div>
    </EpisodeSwipeCard>
  );
}

export const EpisodeSwipeActions: Story = {
  globals: {
    viewport: { value: "lumoraMobileWeb", isRotated: false },
  },
  parameters: {
    docs: {
      story: { inline: false, height: "420px" },
    },
  },
  render: () => (
    <div className="min-h-screen bg-surface-canvas p-6">
      <StorySection
        title="EpisodeSwipeCard"
        description="Mobile-only swipe rail in the Lumora Mobile Web viewport. Use a touch gesture to test it."
      >
        <SwipeCardFixture />
      </StorySection>
    </div>
  ),
};

const transcriptReady = {
  label: describeMessage("podcast:feed.transcript.ready"),
  className:
    "border-status-success-fg/30 bg-status-success-fg/10 text-status-success-fg",
};

const transcriptQueued = {
  label: describeMessage("podcast:feed.transcript.transcribing"),
  className:
    "border-action-primary-bg/30 bg-action-primary-bg/10 text-action-primary-bg",
};

const transcriptMissing = {
  label: describeMessage("podcast:feed.transcript.none"),
  className: "border-border bg-surface-raised text-text-muted",
};

const iconButtonClass =
  "inline-flex h-10 w-10 items-center justify-center rounded-xl border border-border text-text-muted transition-colors hover:border-action-primary-bg/30 hover:text-action-primary-bg";

function EpisodeListFixtures() {
  const [swipedEpisodeId, setSwipedEpisodeId] = useState<
    number | string | null
  >(null);

  const mobileActions = [
    {
      icon: <Download className="h-4 w-4" />,
      onClick: noop,
      className: "bg-surface-raised text-text-primary border border-border",
      title: "Download",
    },
    {
      icon: <Heart className="h-4 w-4" />,
      onClick: noop,
      className:
        "bg-status-error-fg/15 text-status-error-fg border border-status-error-fg/30",
      title: "Favorite",
    },
    {
      icon: <ListPlus className="h-4 w-4" />,
      onClick: noop,
      className:
        "bg-action-primary-bg/15 text-action-primary-bg border border-action-primary-bg/30",
      title: "Playlist",
    },
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-3">
      <PodcastEpisodeListItem
        episode={{
          id: 101,
          title:
            "How to hear unstressed function words in fast workplace conversations",
          published_at: "2026-05-18T09:00:00Z",
          duration_seconds: 1740,
          file_size: 34_000_000,
          chapters: [{ title: "Opening" }, { title: "Practice" }],
        }}
        isCurrentEpisode
        isPlaying
        isLoading={false}
        isFinished={false}
        isOffline
        position={640}
        progressPercent={37}
        isDownloading={false}
        isDownloadError={false}
        isFavorite
        mobileActions={mobileActions}
        swipedEpisodeId={swipedEpisodeId}
        onSwipedEpisodeChange={setSwipedEpisodeId}
        showSwipeHint
        showTranscriptActionHint
        transcriptStatusIconKind="check"
        transcriptBadgeMeta={transcriptReady}
        onPlay={noop}
        onToggleFavorite={noop}
        onOpenPlaylist={noop}
        intensiveListeningButton={
          <button
            type="button"
            className={iconButtonClass}
            title="Intensive listening"
          >
            CC
          </button>
        }
        downloadButton={
          <button type="button" className={iconButtonClass} title="Downloaded">
            <Download className="h-5 w-5" />
          </button>
        }
      />

      <PodcastEpisodeListItem
        episode={{
          id: 102,
          title:
            "Dense item with a long title, queued transcription, active download, and no artwork fallback",
          published_at: "2026-05-11T09:00:00Z",
          duration_seconds: 2580,
          file_size: 48_500_000,
        }}
        isCurrentEpisode={false}
        isPlaying={false}
        isLoading={false}
        isFinished={false}
        isOffline={false}
        position={0}
        progressPercent={0}
        isDownloading
        isDownloadError={false}
        isFavorite={false}
        mobileActions={mobileActions}
        swipedEpisodeId={swipedEpisodeId}
        onSwipedEpisodeChange={setSwipedEpisodeId}
        showSwipeHint={false}
        showTranscriptActionHint={false}
        transcriptStatusIconKind="loader"
        transcriptBadgeMeta={transcriptQueued}
        onPlay={noop}
        onToggleFavorite={noop}
        onOpenPlaylist={noop}
        intensiveListeningButton={null}
        downloadButton={
          <button type="button" className={iconButtonClass} title="Downloading">
            <Download className="h-5 w-5 animate-pulse" />
          </button>
        }
      />

      <PodcastEpisodeListItem
        episode={{
          id: 103,
          title: "Finished episode with muted metadata and missing transcript",
          published_at: "2026-04-29T09:00:00Z",
          duration_seconds: 1260,
        }}
        isCurrentEpisode={false}
        isPlaying={false}
        isLoading={false}
        isFinished
        isOffline={false}
        position={1260}
        progressPercent={100}
        isDownloading={false}
        isDownloadError
        isFavorite={false}
        mobileActions={mobileActions}
        swipedEpisodeId={swipedEpisodeId}
        onSwipedEpisodeChange={setSwipedEpisodeId}
        showSwipeHint={false}
        showTranscriptActionHint={false}
        transcriptStatusIconKind="minus"
        transcriptBadgeMeta={transcriptMissing}
        onPlay={noop}
        onToggleFavorite={noop}
        onOpenPlaylist={noop}
        intensiveListeningButton={null}
        downloadButton={
          <button
            type="button"
            className={iconButtonClass}
            title="Retry download"
          >
            !
          </button>
        }
      />
    </div>
  );
}

export const EpisodeListItemStates: Story = {
  render: () => (
    <StorySection
      title="PodcastEpisodeListItem"
      description="Current playback, offline/favorite, queued transcription, download, missing transcript, and finished states."
    >
      <EpisodeListFixtures />
    </StorySection>
  ),
};

export const PlayerBarDesktopPlaying: Story = {
  render: () => (
    <div className="min-h-[360px] bg-surface-canvas p-6">
      <StorySection
        title="Persistent Player Bar"
        description="Desktop footer playback surface rendered without PodcastContext or router providers."
      >
        <PlayerBarSurface {...basePlayerBarProps} />
      </StorySection>
    </div>
  ),
};

export const PlayerBarDesktopRecovering: Story = {
  render: () => (
    <div className="min-h-[360px] bg-surface-canvas p-6">
      <StorySection
        title="Player Recovery"
        description="The active episode is reconnecting and playback controls remain busy."
      >
        <PlayerBarSurface
          {...basePlayerBarProps}
          isPlaying={false}
          isLoading
          playbackPhase="recovering"
        />
      </StorySection>
    </div>
  ),
};

export const PlayerBarDesktopFailed: Story = {
  render: () => (
    <div className="min-h-[360px] bg-surface-canvas p-6">
      <StorySection
        title="Player Retry"
        description="Playback recovery failed and the play control becomes an explicit retry action."
      >
        <PlayerBarSurface
          {...basePlayerBarProps}
          isPlaying={false}
          isLoading={false}
          playbackPhase="failed"
        />
      </StorySection>
    </div>
  ),
};

export const PlayerBarMobileRecovering: Story = {
  globals: {
    viewport: { value: "lumoraMobileWeb", isRotated: false },
  },
  parameters: {
    docs: { story: { inline: false, height: "520px" } },
  },
  render: () => (
    <div className="min-h-[520px] bg-surface-canvas p-6">
      <StorySection
        title="Mobile Player Recovery"
        description="The expanded mobile player keeps the reconnecting status clear beside its controls."
      >
        <PlayerBarSurface
          {...basePlayerBarProps}
          isPlaying={false}
          isLoading
          playbackPhase="recovering"
          initialMobileHubOpen
          initialMobileHubView="player"
        />
      </StorySection>
    </div>
  ),
};

export const CurrentPodcastListPanelStates: Story = {
  render: () => {
    const panelClassName =
      "w-full overflow-hidden rounded-2xl border border-border-default bg-surface-card/95 shadow-2xl shadow-action-primary-bg/20 backdrop-blur-xl";

    return (
      <div className="min-h-screen bg-surface-canvas p-6">
        <StorySection
          title="Current Podcast List Panel"
          description="Current item equalizer, loading, error, empty, and long-title states for the persistent web player."
        >
          <div className="grid gap-4 lg:grid-cols-2">
            <CurrentPodcastListPanel
              className={panelClassName}
              sourceLabel="Daily Shadowing Playlist"
              isLoading={false}
              error={null}
              items={currentListItems}
              currentEpisodeId={fixtureEpisode.id}
              onClose={noop}
              onSelect={noop}
            />
            <CurrentPodcastListPanel
              className={panelClassName}
              sourceLabel="Clear Speech Lab"
              isLoading
              error={null}
              items={[]}
              currentEpisodeId={fixtureEpisode.id}
              onClose={noop}
              onSelect={noop}
            />
            <CurrentPodcastListPanel
              className={panelClassName}
              sourceLabel="Current podcast list"
              isLoading={false}
              error="We couldn't load the current podcast list. Try again."
              items={[]}
              currentEpisodeId={fixtureEpisode.id}
              onClose={noop}
              onSelect={noop}
            />
            <CurrentPodcastListPanel
              className={panelClassName}
              sourceLabel="Single episode"
              isLoading={false}
              error={null}
              items={[]}
              currentEpisodeId={fixtureEpisode.id}
              onClose={noop}
              onSelect={noop}
            />
          </div>
        </StorySection>
      </div>
    );
  },
};

export const FavoriteGroupedRows: Story = {
  render: () => (
    <StorySection
      title="Favorite Channel Groups"
      description="Grouped favorites header states for expanded and collapsed podcast channels."
    >
      <PodcastFavoriteGroupedRowsFixture />
    </StorySection>
  ),
};

export const PlayerBarLiveCaptions: Story = {
  render: () => (
    <div className="min-h-[460px] bg-surface-canvas p-6">
      <StorySection
        title="Player Bar Live Captions"
        description="Realtime caption panel, active CC state, and recent transcript context."
      >
        <PlayerBarSurface
          {...basePlayerBarProps}
          liveCaptions={{
            status: "listening",
            partialText:
              "you can hear the reduced vowel when the phrase is unstressed",
            recentSegments: [
              "listen for the rhythm before the keyword",
              "the speaker links it with the next sound",
            ],
            isAvailable: true,
          }}
        />
      </StorySection>
    </div>
  ),
};

export const PlayerBarMobileHubNoEpisode: Story = {
  globals: {
    viewport: { value: "lumoraMobileWeb", isRotated: false },
  },
  parameters: {
    docs: { story: { inline: false, height: "420px" } },
  },
  render: () => (
    <div className="min-h-[420px] bg-surface-canvas p-6">
      <StorySection
        title="Mobile Podcast Hub"
        description="Quick-action bubble when there is no active podcast episode."
      >
        <PlayerBarSurface
          {...basePlayerBarProps}
          pathname="/nav"
          currentEpisode={null}
          currentFeed={null}
        />
      </StorySection>
    </div>
  ),
};

export const PlayerBarMobileNowPlaying: Story = {
  globals: {
    viewport: { value: "lumoraMobileWeb", isRotated: false },
  },
  parameters: {
    docs: { story: { inline: false, height: "520px" } },
  },
  render: () => (
    <div className="min-h-[520px] bg-surface-canvas p-6">
      <StorySection
        title="Mobile Now Playing Hub"
        description="Expanded mobile player controls with captions and playback speed affordance."
      >
        <PlayerBarSurface
          {...basePlayerBarProps}
          pathname="/podcast/feed/50"
          initialMobileHubOpen
          initialMobileHubView="player"
          liveCaptions={{
            status: "transcribing",
            partialText: "notice how the stress moves to the content word",
            recentSegments: ["the function words get shorter"],
            isAvailable: true,
          }}
        />
      </StorySection>
    </div>
  ),
};

export const ChannelDiscoveryTrending: Story = {
  render: () => (
    <StorySection
      title="PodcastChannelDiscovery"
      description="Trending channel discovery with local fixture API responses."
    >
      <PodcastChannelDiscovery api={discoveryApi} onPreview={asyncNoop} />
    </StorySection>
  ),
};

export const ChannelDiscoverySearchResults: Story = {
  render: () => (
    <StorySection
      title="Podcast Search Results"
      description="Search mode uses deterministic fixture results and avoids network calls."
    >
      <PodcastChannelDiscovery
        api={discoveryApi}
        initialQuery="speech"
        onPreview={asyncNoop}
      />
    </StorySection>
  ),
};

export const ChannelDiscoverySubscribed: Story = {
  render: () => (
    <StorySection
      title="Subscribed Channel State"
      description="Subscribed items render with the disabled Added state."
    >
      <PodcastChannelDiscovery
        api={{
          ...discoveryApi,
          searchPodcasts: async () => [searchChannelFixtures[2]],
        }}
        initialQuery="news"
      />
    </StorySection>
  ),
};

export const ChannelDiscoveryTrendingLoading: Story = {
  render: () => <ChannelDiscoveryFixture scenario="trending-loading" />,
};

export const ChannelDiscoverySearchLoading: Story = {
  render: () => <ChannelDiscoveryFixture scenario="search-loading" />,
};

export const ChannelDiscoveryTrendingEmpty: Story = {
  render: () => <ChannelDiscoveryFixture scenario="trending-empty" />,
};

export const ChannelDiscoverySearchEmpty: Story = {
  render: () => <ChannelDiscoveryFixture scenario="search-empty" />,
};

export const ChannelDiscoveryLoadFailure: Story = {
  render: () => <ChannelDiscoveryFixture scenario="trending-failure" />,
};

export const ChannelDiscoverySearchFailure: Story = {
  render: () => <ChannelDiscoveryFixture scenario="search-failure" />,
};

export const ChannelDiscoveryCategoriesFailure: Story = {
  render: () => <ChannelDiscoveryFixture scenario="categories-failure" />,
};

export const ChannelDiscoveryFeedOpening: Story = {
  render: () => <ChannelDiscoveryFixture scenario="feed-loading" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const submit = canvas.getByRole("button", {
      name: "Search or open podcast",
    });
    await userEvent.click(submit);
    await expect(await canvas.findByRole("status")).toHaveTextContent(
      "Opening podcast…",
    );
    await expect(submit).toBeDisabled();
  },
};

export const ChannelDiscoveryFeedFailure: Story = {
  render: () => <ChannelDiscoveryFixture scenario="feed-failure" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      canvas.getByRole("button", { name: "Search or open podcast" }),
    );
    await expect(
      await within(
        canvas.getByRole("region", { name: "Notifications" }),
      ).findByRole("alert"),
    ).toHaveTextContent("We couldn't open this podcast feed.");
  },
};

export const ChannelDiscoverySubscribing: Story = {
  render: () => <ChannelDiscoveryFixture scenario="subscription-loading" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    const subscribe = await canvas.findByRole("button", {
      name: "Subscribe to Clear Speech Daily",
    });
    await userEvent.click(subscribe);
    await waitFor(() => expect(subscribe).toHaveAttribute("aria-busy", "true"));
    await expect(subscribe).toBeDisabled();
  },
};

export const ChannelDiscoverySubscriptionFailure: Story = {
  render: () => <ChannelDiscoveryFixture scenario="subscription-failure" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(
      await canvas.findByRole("button", {
        name: "Subscribe to Clear Speech Daily",
      }),
    );
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "We couldn't subscribe to this podcast. Try again.",
    );
  },
};

export const ChannelDiscoveryPreviewFailure: Story = {
  render: () => <ChannelDiscoveryFixture scenario="preview-failure" />,
  play: async ({ canvasElement }) => {
    const canvas = within(canvasElement);
    await userEvent.click(await canvas.findByText("Clear Speech Daily"));
    await expect(await canvas.findByRole("alert")).toHaveTextContent(
      "We couldn't preview this podcast. Try again.",
    );
  },
};

export const ChannelDiscoveryCompactSourceMode: Story = {
  render: () => (
    <div className="max-w-2xl rounded-3xl border border-border bg-surface-canvas p-5">
      <PodcastChannelDiscovery
        compact
        api={discoveryApi}
        initialQuery="workplace"
        onPreview={asyncNoop}
      />
    </div>
  ),
};
