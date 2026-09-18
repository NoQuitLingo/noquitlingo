import { View } from "react-native";
import type {
  LocalSourceLibrarySource,
  SourceShelfItem,
} from "@lumoralingo/api";

import { SourceSelectorCard } from "../../features/sources/screens/SourceSelectorCard";
import { SourceShelfGrid } from "../../features/sources/screens/SourceShelfGrid";
import {
  EmptySourcesPrompt,
  LoadingSourcesCard,
  SourcesMessageBanner,
  SourcesPageTitle,
} from "../../features/sources/screens/SourcesScreenParts";

const meta = {
  title: "Patterns/Mobile/Local Library Sources",
};

export default meta;

const noop = () => {};

const shelfItems = [
  {
    item_db_id: 101,
    source_id: "builtin:reading:local",
    item_id: "patient-listening",
    title: "Patient Listening: A Reader With A Longer Title",
    source_type: "reading",
    source_format: "epub",
    index_status: "indexed",
    indexed_units: 28,
    mode_capabilities: { reading: "native", sentence_study: "native" },
    updated_at: "2026-06-15T09:30:00Z",
    library_folder: { folder_key: "reading/graded" },
  },
  {
    item_db_id: 102,
    source_id: "builtin:reading:local",
    item_id: "indexing-book",
    title: "Background Indexing In Progress",
    source_type: "reading",
    source_format: "epub",
    index_status: "indexing",
    indexed_units: 12,
    mode_capabilities: { reading: "derivable", sentence_study: "derivable" },
    updated_at: "2026-06-14T14:00:00Z",
  },
  {
    item_db_id: 103,
    source_id: "builtin:reading:local",
    item_id: "drm-book",
    title: "DRM Protected Import",
    source_type: "reading",
    source_format: "epub",
    index_status: "failed",
    index_error: "DRM protected content cannot be indexed",
    mode_capabilities: {
      reading: "unsupported",
      sentence_study: "unsupported",
    },
    updated_at: "2026-06-13T18:00:00Z",
  },
  {
    item_db_id: 104,
    source_id: "builtin:reading:local",
    item_id: "pdf-reference",
    title: "PDF Reference Notes",
    source_type: "reading",
    source_format: "pdf",
    index_status: "pending_materialization",
    mode_capabilities: { pdf: "native", reading: "unsupported" },
    updated_at: "2026-06-10T12:00:00Z",
  },
] as unknown as SourceShelfItem[];

const sources = [
  {
    source_id: "builtin:reading:local",
    source_type: "reading",
    title: "Local Books",
    item_count: 1280,
    items: shelfItems,
  },
  {
    source_id: "builtin:visual-reading:local",
    source_type: "visual-reading",
    title: "Comics",
    item_count: 42,
    items: [
      {
        item_db_id: 201,
        source_type: "visual-reading",
        title: "Quiet City Frames",
        mode_capabilities: { visual_reading: "native" },
      },
    ],
  },
  {
    source_id: "builtin:audiobook:local",
    source_type: "audiobook",
    title: "Audiobooks",
    item_count: 7,
    items: [
      {
        item_db_id: 301,
        source_type: "audiobook",
        title: "Slow Conversations",
        mode_capabilities: {
          audiobook_casual: "native",
          audiobook_timeline: "native",
        },
      },
    ],
  },
] as unknown as LocalSourceLibrarySource[];

export const SourceSelectorStates = {
  render: () => (
    <View className="gap-4">
      <SourceSelectorCard
        activeSource={sources[0]}
        sources={sources}
        onSelectSource={noop}
      />
      <SourceSelectorCard
        activeSource={null}
        sources={sources}
        onSelectSource={noop}
      />
    </View>
  ),
};

export const ShelfGridStates = {
  render: () => (
    <View className="h-[720px]">
      <SourceShelfGrid
        activeSourceType="reading"
        imageAuthToken={null}
        isLoading={false}
        items={shelfItems}
        ListHeaderComponent={
          <View className="px-4 pt-4">
            <SourcesPageTitle
              isRefreshPending={false}
              isUploadPending={false}
              onRefresh={noop}
              onUpload={noop}
            />
            <SourcesMessageBanner message="Indexing is running in the background for one local book." />
          </View>
        }
        onSelectItem={noop}
      />
    </View>
  ),
};

export const LoadingAndEmptyStates = {
  render: () => (
    <View className="gap-4">
      <View className="h-64 overflow-hidden rounded-2xl">
        <LoadingSourcesCard />
      </View>
      <EmptySourcesPrompt />
      <View className="h-72">
        <SourceShelfGrid
          activeSourceType="reading"
          imageAuthToken={null}
          isLoading
          items={[]}
          onSelectItem={noop}
        />
      </View>
    </View>
  ),
};

export const RetainedShelfRefreshing = {
  render: () => (
    <View className="h-[720px]">
      <SourceShelfGrid
        activeSourceType="reading"
        imageAuthToken={null}
        isLoading={false}
        items={shelfItems}
        ListHeaderComponent={
          <View className="px-4 pt-4">
            <SourcesPageTitle
              isRefreshPending
              isUploadPending={false}
              onRefresh={noop}
              onUpload={noop}
            />
          </View>
        }
        onSelectItem={noop}
      />
    </View>
  ),
};

export const RetainedShelfRefreshFailed = {
  render: () => (
    <View className="h-[720px]">
      <SourceShelfGrid
        activeSourceType="reading"
        imageAuthToken={null}
        isLoading={false}
        items={shelfItems}
        ListHeaderComponent={
          <View className="px-4 pt-4">
            <SourcesPageTitle
              isRefreshPending={false}
              isUploadPending={false}
              onRefresh={noop}
              onUpload={noop}
            />
            <SourcesMessageBanner
              message="The latest library update could not be loaded. Previously saved books are still shown."
              onRetry={noop}
            />
          </View>
        }
        onSelectItem={noop}
      />
    </View>
  ),
};

export const RetainedShelfRefreshingDark = {
  ...RetainedShelfRefreshing,
  parameters: { theme: "dark" },
};

export const RetainedShelfRefreshFailedDark = {
  ...RetainedShelfRefreshFailed,
  parameters: { theme: "dark" },
};
