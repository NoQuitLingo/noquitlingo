import { View } from "react-native";
import type {
  SourceDiscoverItem,
  SourceDownloadItem,
  SourceShelfItem,
  SourceSubscriptionItem,
} from "@lumoralingo/api";

import { DiscoverSourceCard } from "../../features/sources/screens/DiscoverSourceCard";
import { SourceSelectorCard } from "../../features/sources/screens/SourceSelectorCard";
import { SourceShelfGrid } from "../../features/sources/screens/SourceShelfGrid";
import {
  DiscoverControls,
  EmptySourcesPrompt,
  LoadingSourcesCard,
  SourcesBackButton,
  SourcesMessageBanner,
  SourcesPageTitle,
  SourcesTabRail,
} from "../../features/sources/screens/SourcesScreenParts";

const meta = {
  title: "Patterns/Mobile/Sources",
};

export default meta;

const noop = () => {};

const readingSubscription: SourceSubscriptionItem = {
  subscription_id: 11,
  source_id: "builtin:reading:local",
  source_type: "reading",
  title: "Local Reading Shelf",
  summary: "Imported books and reading collections.",
  supports: ["reading", "sentence_study"],
} as SourceSubscriptionItem;

const podcastSubscription: SourceSubscriptionItem = {
  subscription_id: 12,
  source_id: "discover:podcast:slow-radio",
  source_type: "podcast",
  title: "Slow Radio English",
  summary: "Weekly listening practice episodes.",
  supports: ["podcast"],
} as SourceSubscriptionItem;

const readingDiscover: SourceDiscoverItem = {
  source_id: "discover:reading:modern-essays",
  source_type: "reading",
  title: "Modern Essays",
  summary: "Curated essays with sentence study and reading mode support.",
  supports: ["reading", "sentence_study"],
} as SourceDiscoverItem;

const podcastDiscover: SourceDiscoverItem = {
  source_id: podcastSubscription.source_id,
  source_type: "podcast",
  title: podcastSubscription.title,
  summary: podcastSubscription.summary,
  supports: ["podcast"],
} as SourceDiscoverItem;

const audiobookDiscover: SourceDiscoverItem = {
  source_id: "discover:audiobook:graded-classics",
  source_type: "audiobook",
  title: "Graded Classics Audio",
  summary: "Chapter audio with synced subtitles for extensive listening.",
  supports: ["audiobook", "reading"],
} as SourceDiscoverItem;

const makeShelfItem = (
  itemDbId: number,
  title: string,
  overrides: Partial<SourceShelfItem> = {},
): SourceShelfItem =>
  ({
    item_db_id: itemDbId,
    item_id: `story-item-${itemDbId}`,
    title,
    summary: "Storybook fixture shelf item.",
    item_type: "book",
    published_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-02T00:00:00Z",
    mode_capabilities: {
      reading: "native",
      sentence_study: "derivable",
      audiobook: "unsupported",
    },
    resources: {
      native: [
        {
          resource_id: "story-resource-reading",
          kind: "epub",
          download_url: "story://downloads/reading.epub",
        },
      ],
    },
    ...overrides,
  }) as SourceShelfItem;

const completedDownload: SourceDownloadItem = {
  download_id: 501,
  item_db_id: 101,
  status: "completed",
  progress_bytes: 120000,
  total_bytes: 120000,
  last_error: null,
} as SourceDownloadItem;

const downloadingDownload: SourceDownloadItem = {
  download_id: 502,
  item_db_id: 102,
  status: "downloading",
  progress_bytes: 45000,
  total_bytes: 100000,
  last_error: null,
} as SourceDownloadItem;

const failedDownload: SourceDownloadItem = {
  download_id: 503,
  item_db_id: 103,
  status: "failed",
  progress_bytes: 0,
  total_bytes: 100000,
  last_error: "Network interrupted while saving the local file.",
} as SourceDownloadItem;

const shelfItems = [
  makeShelfItem(101, "Quiet City Essays"),
  makeShelfItem(102, "Listening Walks"),
  makeShelfItem(103, "Grammar In Context"),
  makeShelfItem(104, "No Native Download", {
    resources: { native: [] },
    mode_capabilities: { reading: "derivable" },
  }),
];

const downloadByItemId = new Map<number, SourceDownloadItem>([
  [101, completedDownload],
  [102, downloadingDownload],
  [103, failedDownload],
]);

export const DiscoverCards = {
  render: () => (
    <View className="gap-4">
      <DiscoverSourceCard
        item={readingDiscover}
        imageAuthToken={null}
        pendingSubscribeSourceId={null}
        pendingUnsubscribeSubscriptionId={null}
        previewCoverUrls={[]}
        sourceCount={24}
        subscribed={false}
        onSubscribe={noop}
        onUnsubscribe={noop}
      />
      <DiscoverSourceCard
        item={podcastDiscover}
        imageAuthToken={null}
        linkedSubscription={podcastSubscription}
        pendingSubscribeSourceId={null}
        pendingUnsubscribeSubscriptionId={podcastSubscription.subscription_id}
        previewCoverUrls={[]}
        sourceCount={88}
        subscribed
        onSubscribe={noop}
        onUnsubscribe={noop}
      />
      <DiscoverSourceCard
        item={audiobookDiscover}
        imageAuthToken={null}
        pendingSubscribeSourceId={audiobookDiscover.source_id}
        pendingUnsubscribeSubscriptionId={null}
        previewCoverUrls={[]}
        sourceCount={9}
        subscribed={false}
        onSubscribe={noop}
        onUnsubscribe={noop}
      />
    </View>
  ),
};

export const SelectorAndControls = {
  render: () => (
    <View className="gap-4">
      <SourcesBackButton onPress={noop} />
      <SourcesPageTitle
        title="Sources"
        description="Story states for subscribed sources, discovery filters, and shelf controls."
      />
      <SourcesTabRail activeTab="discover" onChange={noop} />
      <SourcesMessageBanner message="Library was refreshed from local story fixtures." />
      <SourceSelectorCard
        activeSub={readingSubscription}
        activeSubId={readingSubscription.subscription_id}
        activeSourceSummary="2 reading modes · 24 items"
        isMenuOpen
        isPodcastSourceActive={false}
        isRefreshPending={false}
        subscriptions={[readingSubscription, podcastSubscription]}
        onRefresh={noop}
        onSelectSubscription={noop}
        onToggleMenu={noop}
      />
      <DiscoverControls
        discoverInput="essay"
        discoverQuery="essay"
        discoverSourceTypeFilter="reading"
        discoverCountByType={{ all: 6, reading: 3, podcast: 2, audiobook: 1 }}
        visibleCount={3}
        subscribedCount={1}
        setDiscoverInput={noop}
        setDiscoverQuery={noop}
        setDiscoverSourceTypeFilter={noop}
      />
    </View>
  ),
};

export const ShelfDownloadStates = {
  render: () => (
    <View className="h-[760px]">
      <SourceShelfGrid
        activeSourceType="reading"
        downloadByItemId={downloadByItemId}
        imageAuthToken={null}
        isLoading
        items={shelfItems}
        openDownloadMenuItemId={103}
        startingDownloadItemIds={new Set([104])}
        onDeleteDownload={noop}
        onOpenItem={noop}
        onStartDownload={noop}
        onToggleDownloadMenu={noop}
        onVerifyDownload={noop}
      />
    </View>
  ),
};

export const EmptyAndLoadingStates = {
  render: () => (
    <View className="gap-4">
      <View className="h-56 overflow-hidden rounded-3xl">
        <LoadingSourcesCard />
      </View>
      <EmptySourcesPrompt onOpenDiscover={noop} />
      <View className="h-44">
        <SourceShelfGrid
          activeSourceType="reading"
          downloadByItemId={new Map()}
          imageAuthToken={null}
          isLoading={false}
          items={[]}
          openDownloadMenuItemId={null}
          startingDownloadItemIds={new Set()}
          onDeleteDownload={noop}
          onOpenItem={noop}
          onStartDownload={noop}
          onToggleDownloadMenu={noop}
          onVerifyDownload={noop}
        />
      </View>
    </View>
  ),
};
