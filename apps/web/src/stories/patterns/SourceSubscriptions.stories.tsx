import { useRef, useState } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type {
  SourceDiscoverItem,
  SourceDownloadItem,
  SourceShelfItem,
  SourceSubscriptionItem,
} from "@lumoralingo/api";

import { AppTopNavTabList } from "../../components/layout/AppTopNav";
import type { TopNavTabId } from "../../components/layout/appTopNavConfig";
import ActiveSourceSelector from "../../views/sourceSubscriptions/ActiveSourceSelector";
import DiscoverDeck from "../../views/sourceSubscriptions/DiscoverDeck";
import ShelfItemsGrid from "../../views/sourceSubscriptions/ShelfItemsGrid";
import { StoryGrid, StorySection } from "../storybook-layout";

const meta = {
  title: "Patterns/Web/Source Subscriptions",
  parameters: { layout: "fullscreen" },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

const noop = () => {};
const noopAsync = async () => {};

const subscriptions: SourceSubscriptionItem[] = [
  {
    subscription_id: 11,
    source_id: "src:reading:atlantic",
    source_type: "reading",
    title: "Atlantic Essays",
    summary: "Long-form essays with sentence study support.",
    supports: ["reading", "sentence_study"],
  },
  {
    subscription_id: 12,
    source_id: "src:podcast:science-weekly",
    source_type: "podcast",
    title: "Science Weekly",
    summary: "Podcast episodes for listening and intensive transcript study.",
    supports: ["podcast", "listening"],
  },
  {
    subscription_id: 13,
    source_id: "src:audiobook:public-domain",
    source_type: "audiobook",
    title: "Public Domain Audiobooks",
    summary: "Classic audiobooks with synced subtitle timelines.",
    supports: ["audiobook", "listening"],
  },
];

const discoverItems: SourceDiscoverItem[] = [
  {
    source_id: subscriptions[0].source_id,
    source_type: "reading",
    title: subscriptions[0].title,
    summary: subscriptions[0].summary,
    supports: subscriptions[0].supports,
  },
  {
    source_id: "src:reading:new-yorker",
    source_type: "reading",
    title: "New Yorker Features",
    summary: "Curated reporting for advanced reading practice.",
    supports: ["reading", "sentence_study", "review"],
  },
  {
    source_id: subscriptions[1].source_id,
    source_type: "podcast",
    title: subscriptions[1].title,
    summary: subscriptions[1].summary,
    supports: subscriptions[1].supports,
  },
  {
    source_id: "src:audiobook:modern-short-stories",
    source_type: "audiobook",
    title: "Modern Short Stories",
    summary: "Compact fiction with subtitle-first listening flows.",
    supports: ["audiobook", "listening", "review"],
  },
];

const shelfItems: SourceShelfItem[] = [
  {
    item_db_id: 501,
    item_id: "atlantic-001",
    title: "How Memory Shapes Fluent Reading",
    summary: "A deterministic fixture article.",
    item_type: "article",
    published_at: "2026-05-24T10:00:00.000Z",
    updated_at: "2026-05-25T10:00:00.000Z",
    mode_capabilities: {
      reading: "native",
      sentence_study: "derivable",
      review: "unsupported",
    },
    resources: {
      native: [
        {
          resource_id: "epub",
          kind: "epub",
          mime: "application/epub+zip",
          size_bytes: 1_240_000,
          download_url: "/api/sources/items/501/download",
        },
      ],
    },
  },
  {
    item_db_id: 502,
    item_id: "atlantic-002",
    title: "The Practice Loop",
    item_type: "article",
    published_at: "2026-05-20T10:00:00.000Z",
    updated_at: "2026-05-21T10:00:00.000Z",
    mode_capabilities: {
      reading: "native",
      sentence_study: "derivable",
    },
    resources: {
      native: [
        {
          resource_id: "epub",
          kind: "epub",
          download_url: "/api/sources/items/502/download",
        },
      ],
    },
  },
  {
    item_db_id: 503,
    item_id: "atlantic-003",
    title: "Offline Study, Online Progress",
    item_type: "article",
    published_at: "2026-05-18T10:00:00.000Z",
    updated_at: "2026-05-18T10:00:00.000Z",
    mode_capabilities: {
      reading: "native",
      sentence_study: "derivable",
    },
    resources: {
      native: [
        {
          resource_id: "epub",
          kind: "epub",
          download_url: "/api/sources/items/503/download",
        },
      ],
    },
  },
  {
    item_db_id: 504,
    item_id: "atlantic-004",
    title: "An Archived Article With Repair Needed",
    item_type: "article",
    published_at: "2026-05-10T10:00:00.000Z",
    updated_at: "2026-05-11T10:00:00.000Z",
    mode_capabilities: {
      reading: "native",
      sentence_study: "unsupported",
    },
    resources: {
      native: [
        {
          resource_id: "epub",
          kind: "epub",
          download_url: "/api/sources/items/504/download",
        },
      ],
    },
  },
];

const downloads: SourceDownloadItem[] = [
  {
    download_id: 9001,
    source_id: subscriptions[0].source_id,
    item_db_id: 501,
    item_id: "atlantic-001",
    title: shelfItems[0].title,
    mode: "reading",
    storage_backend: "local",
    status: "queued",
    progress_bytes: 0,
    total_bytes: 1_240_000,
    created_at: "2026-05-25T10:00:00.000Z",
    updated_at: "2026-05-25T10:01:00.000Z",
  },
  {
    download_id: 9002,
    source_id: subscriptions[0].source_id,
    item_db_id: 502,
    item_id: "atlantic-002",
    title: shelfItems[1].title,
    mode: "reading",
    storage_backend: "local",
    status: "downloading",
    progress_bytes: 620_000,
    total_bytes: 1_000_000,
    created_at: "2026-05-24T10:00:00.000Z",
    updated_at: "2026-05-24T10:02:00.000Z",
  },
  {
    download_id: 9003,
    source_id: subscriptions[0].source_id,
    item_db_id: 503,
    item_id: "atlantic-003",
    title: shelfItems[2].title,
    mode: "reading",
    storage_backend: "local",
    status: "completed",
    progress_bytes: 1_050_000,
    total_bytes: 1_050_000,
    local_path: "downloads/reading/atlantic-003.epub",
    created_at: "2026-05-23T10:00:00.000Z",
    updated_at: "2026-05-23T10:10:00.000Z",
  },
  {
    download_id: 9004,
    source_id: subscriptions[0].source_id,
    item_db_id: 504,
    item_id: "atlantic-004",
    title: shelfItems[3].title,
    mode: "reading",
    storage_backend: "local",
    status: "failed",
    progress_bytes: 180_000,
    total_bytes: 920_000,
    last_error: "Checksum mismatch after download.",
    created_at: "2026-05-22T10:00:00.000Z",
    updated_at: "2026-05-22T10:06:00.000Z",
  },
];

function DiscoverDeckFixture({
  items = discoverItems,
  mobile = false,
}: {
  items?: SourceDiscoverItem[];
  mobile?: boolean;
}) {
  const deckRef = useRef<HTMLDivElement | null>(null);
  const subscriptionBySourceId = new Map(
    subscriptions.map((subscription) => [subscription.source_id, subscription]),
  );
  const subscribedSourceIds = new Set(
    subscriptions.map((subscription) => subscription.source_id),
  );

  return (
    <div className={mobile ? "h-[52rem]" : "h-[30rem]"}>
      <DiscoverDeck
        discoverDeckRef={deckRef}
        discoverItemCountBySourceId={{
          "src:reading:atlantic": 24,
          "src:reading:new-yorker": 18,
          "src:podcast:science-weekly": 42,
          "src:audiobook:modern-short-stories": null,
        }}
        discoverPreviewCoversBySourceId={{}}
        filteredDiscoverItems={items}
        handleDiscoverDeckMouseDown={noop}
        handleDiscoverDeckScroll={noop}
        handleDiscoverDeckTouchStart={noop}
        handleDiscoverDeckWheel={noop}
        handleSubscribe={noop}
        handleUnsubscribe={noop}
        isMobileDiscoverLayout={mobile}
        loopedDiscoverItems={mobile ? items : [...items, ...items]}
        pendingSubscribeSourceId="src:reading:new-yorker"
        pendingUnsubscribeSubscriptionId={12}
        subscribedSourceIds={subscribedSourceIds}
        subscriptionBySourceId={subscriptionBySourceId}
      />
    </div>
  );
}

function ShelfFixture({ empty = false }: { empty?: boolean }) {
  const [openDownloadMenuItemId, setOpenDownloadMenuItemId] = useState<
    number | null
  >(504);
  const downloadByItemId = new Map(
    downloads.map((download) => [download.item_db_id, download]),
  );

  if (empty) {
    return (
      <div className="rounded-2xl border border-dashed border-border-default bg-surface-card/75 p-6 text-sm text-text-muted">
        <ShelfItemsGrid
          activeSourceType="reading"
          downloadByItemId={new Map()}
          onCloseDownloadMenu={noop}
          onDeleteDownload={noop}
          onDownload={noop}
          onOpen={noopAsync}
          onToggleDownloadMenu={noop}
          onVerifyDownload={noop}
          openDownloadMenuItemId={null}
          shelfItems={[]}
          startingDownloadItemIds={new Set()}
        />
        No saved items for this source yet.
      </div>
    );
  }

  return (
    <ShelfItemsGrid
      activeSourceType="reading"
      downloadByItemId={downloadByItemId}
      onCloseDownloadMenu={() => setOpenDownloadMenuItemId(null)}
      onDeleteDownload={noop}
      onDownload={noop}
      onOpen={noopAsync}
      onToggleDownloadMenu={(itemId) =>
        setOpenDownloadMenuItemId((current) =>
          current === itemId ? null : itemId,
        )
      }
      onVerifyDownload={noop}
      openDownloadMenuItemId={openDownloadMenuItemId}
      shelfItems={shelfItems}
      startingDownloadItemIds={new Set([501])}
    />
  );
}

function SourceSelectorFixture() {
  const [activeSubId, setActiveSubId] = useState(11);
  const activeSub =
    subscriptions.find((subscription) => subscription.subscription_id === activeSubId) ??
    subscriptions[0];

  return (
    <ActiveSourceSelector
      activeSubId={activeSubId}
      activeSummary={activeSub.summary ?? "No source summary available."}
      activeTitle={activeSub.title}
      onSelect={setActiveSubId}
      subscriptions={subscriptions}
    />
  );
}

function NavChromeFixture() {
  const [activeTab, setActiveTab] = useState<TopNavTabId>("sources");
  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-border bg-surface-card p-4 shadow-soft">
        <AppTopNavTabList
          activeTab={activeTab}
          onTabClick={(tabId) => setActiveTab(tabId)}
          variant="desktop"
        />
      </div>
      <div className="rounded-2xl border border-border bg-surface-canvas p-4 shadow-soft">
        <AppTopNavTabList
          activeTab={activeTab}
          onTabClick={(tabId) => setActiveTab(tabId)}
          variant="mobile"
        />
      </div>
    </div>
  );
}

export const NavChromeStates: Story = {
  render: () => (
    <StorySection
      title="Navigation Chrome"
      description="Real AppTopNav tab child for desktop and mobile states without auth/router coupling."
    >
      <NavChromeFixture />
    </StorySection>
  ),
};

export const DiscoverSubscriptionStates: Story = {
  render: () => (
    <div className="space-y-5">
      <StorySection
        title="Discover Deck"
        description="Subscribed, unsubscribed, subscribe-pending, and unsubscribe-pending source cards."
      >
        <DiscoverDeckFixture />
      </StorySection>
      <StorySection title="Discover Empty And Error States">
        <StoryGrid>
          <DiscoverDeckFixture items={[]} />
          <div className="rounded-[1.2rem] border border-border bg-surface-card/95 p-4 text-sm text-text-muted shadow-soft">
            Could not refresh discover sources. Check the source index and try
            again.
          </div>
        </StoryGrid>
      </StorySection>
    </div>
  ),
};

export const LibraryShelfDownloadStates: Story = {
  render: () => (
    <div className="space-y-5">
      <StorySection
        title="Active Source Selector"
        description="Interactive selector with reading, podcast, and audiobook subscriptions."
      >
        <div className="max-w-xl">
          <SourceSelectorFixture />
        </div>
      </StorySection>
      <StorySection
        title="Shelf Downloads"
        description="Queued, in-progress, completed, failed, and retry menu states."
      >
        <ShelfFixture />
      </StorySection>
      <StorySection title="Empty Shelf">
        <ShelfFixture empty />
      </StorySection>
    </div>
  ),
};

export const MobileDiscoverLayout: Story = {
  globals: {
    viewport: { value: "lumoraMobileWeb", isRotated: false },
  },
  render: () => (
    <StorySection title="Mobile Discover Deck">
      <DiscoverDeckFixture mobile />
    </StorySection>
  ),
};
