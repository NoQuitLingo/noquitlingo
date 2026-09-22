import { View } from "react-native";

import { ComicLibraryCard } from "../../features/visual-reading/ComicLibraryParts";
import type {
  ComicCatalogItemWithProgress,
  ContentOcrJobResponse,
} from "../../features/visual-reading/comicApi";

const meta = {
  title: "Patterns/Mobile/Visual Reading Library",
};

export default meta;

const noop = () => {};

const baseProgress = {
  source_id: "comic:quiet-city",
  source_type: "comic",
  anchor: { kind: "page", index: 17 },
  updated_at: "2026-06-01T08:30:00Z",
} as const;

const items: ComicCatalogItemWithProgress[] = [
  {
    id: "quiet-city",
    source_id: "comic:quiet-city",
    title: "Quiet City Frames",
    format: "cbz",
    page_count: 64,
    progress: baseProgress,
    last_read_at: "2026-06-01T08:30:00Z",
  },
  {
    id: "moonlit-grammar",
    source_id: "comic:moonlit-grammar",
    title: "Moonlit Grammar Notes With A Long Title",
    format: "zip",
    page_count: 32,
  },
  {
    id: "completed-reader",
    source_id: "comic:completed-reader",
    title: "Completed Reader",
    format: "epub",
    page_count: 18,
    is_completed: true,
  },
  {
    id: "broken-rar",
    source_id: "comic:broken-rar",
    title: "Broken RAR Archive",
    format: "rar",
    page_count: 0,
    metadata: {
      problem_detail: "Archive header could not be read.",
      recommended_action: "Re-export the file as CBZ.",
    },
    card_state: "unreadable",
  },
];

const processingOcrJob = {
  status: "processing",
  progress_percent: 46,
  total_targets: 64,
  processed_targets: 29,
  ready_targets: 25,
  no_text_targets: 2,
  failed_targets: 2,
} as ContentOcrJobResponse;

const failedOcrJob = {
  status: "completed",
  progress_percent: 100,
  total_targets: 18,
  processed_targets: 18,
  ready_targets: 0,
  no_text_targets: 0,
  failed_targets: 18,
} as ContentOcrJobResponse;

export const CardStates = {
  render: () => (
    <View className="flex-row flex-wrap gap-3">
      <ComicLibraryCard
        item={items[0]}
        imageAuthToken={null}
        ocrJob={processingOcrJob}
        onOpen={noop}
        onStartOcrJob={noop}
      />
      <ComicLibraryCard
        item={items[1]}
        imageAuthToken={null}
        onOpen={noop}
        onStartOcrJob={noop}
      />
      <ComicLibraryCard
        item={items[2]}
        imageAuthToken={null}
        ocrJob={failedOcrJob}
        onOpen={noop}
        onStartOcrJob={noop}
      />
      <ComicLibraryCard
        item={items[3]}
        imageAuthToken={null}
        onOpen={noop}
        onStartOcrJob={noop}
      />
    </View>
  ),
};

export const OcrStartingState = {
  render: () => (
    <View className="flex-row">
      <ComicLibraryCard
        item={items[0]}
        imageAuthToken={null}
        isStartingOcrJob
        onOpen={noop}
        onStartOcrJob={noop}
      />
    </View>
  ),
};
