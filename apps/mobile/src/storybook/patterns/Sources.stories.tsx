import { View } from "react-native";
import type {
  SourceDownloadItem,
  SourceShelfItem,
  SourceSubscriptionItem,
} from "@lumoralingo/api";

import { SourceSelectorCard } from "../../features/sources/screens/SourceSelectorCard";
import { SourceShelfGrid } from "../../features/sources/screens/SourceShelfGrid";
import {
  EmptySourcesPrompt,
  LoadingSourcesCard,
  SourcesBackButton,
  SourcesMessageBanner,
  SourcesPageTitle,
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

export const SelectorAndMessages = {
  render: () => (
    <View className="gap-4">
      <SourcesBackButton onPress={noop} />
      <SourcesPageTitle
        title="Sources"
        description="Story states for subscribed sources and shelf controls."
      />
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
      <EmptySourcesPrompt />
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
