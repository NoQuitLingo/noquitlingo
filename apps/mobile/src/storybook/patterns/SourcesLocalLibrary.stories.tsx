import { View } from "react-native";
import type { SourceShelfItem } from "@noquitlingo/api";

import { MobileLibraryToolbar } from "../../components/library/MobileLibraryToolbar";
import { SourceShelfGrid } from "../../features/sources/screens/SourceShelfGrid";
import {
  BooksLibraryEmptyState,
  LoadingSourcesCard,
  SourcesMessageBanner,
} from "../../features/sources/screens/SourcesScreenParts";

const meta = {
  title: "Patterns/Mobile/Books Library",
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

function BooksShelf({
  isLoading = false,
  message,
}: {
  isLoading?: boolean;
  message?: string;
}) {
  return (
    <View className="h-[720px]">
      <SourceShelfGrid
        activeSourceType="reading"
        imageAuthToken={null}
        isLoading={isLoading}
        items={isLoading ? [] : shelfItems}
        shelfIdentity="builtin:reading:local"
        ListHeaderComponent={
          <View className="px-4 pt-4">
            <MobileLibraryToolbar
              addAction={{ accessibilityLabel: "Add files", onPress: noop }}
              search={{ noun: "books", onChange: noop, query: "" }}
              onRefresh={noop}
            />
            {message ? <SourcesMessageBanner message={message} /> : null}
          </View>
        }
        onSelectItem={noop}
      />
    </View>
  );
}

export const BooksShelfGrid = {
  render: () => <BooksShelf />,
};

export const BooksShelfGridDark = {
  ...BooksShelfGrid,
  parameters: { theme: "dark" },
};

export const ColdStartNavigation = {
  render: () => <BooksShelf isLoading />,
};

export const ColdStartNavigationDark = {
  ...ColdStartNavigation,
  parameters: { theme: "dark" },
};

export const LoadingAndEmptyStates = {
  render: () => (
    <View className="gap-4">
      <View className="h-64 overflow-hidden rounded-2xl">
        <LoadingSourcesCard />
      </View>
      <BooksLibraryEmptyState onAddBook={noop} />
      <View className="h-72">
        <SourceShelfGrid
          activeSourceType="reading"
          imageAuthToken={null}
          isLoading
          items={[]}
          shelfIdentity="storybook:loading"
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
        shelfIdentity="storybook:refreshing"
        ListHeaderComponent={
          <View className="px-4 pt-4">
            <MobileLibraryToolbar
              addAction={{ accessibilityLabel: "Add files", onPress: noop }}
              search={{ noun: "books", onChange: noop, query: "" }}
              isRefreshPending
              onRefresh={noop}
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
    <BooksShelf message="The latest library update could not be loaded. Previously saved books are still shown." />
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
