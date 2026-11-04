import { useState } from "react";
import { ScrollView, Text, View } from "react-native";

import { StyledPressable } from "../../components/ui/StyledPressable";
import { ComicLibraryCard } from "../../features/visual-reading/ComicLibraryParts";
import type {
  ComicCatalogItemWithProgress,
  ContentOcrJobResponse,
} from "../../features/visual-reading/comicApi";

const meta = {
  title: "Patterns/Mobile/Visual Reading Library",
  parameters: { theme: "light" },
};

export default meta;

const noop = () => {};

const baseProgress = {
  source_id: "comic:quiet-city",
  source_type: "comic",
  anchor: { kind: "page", index: 17 },
  updated_at: "2026-06-01T08:30:00Z",
} as const;

const items = [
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
] satisfies ComicCatalogItemWithProgress[];

const queuedOcrJob: ContentOcrJobResponse = {
  job_id: 1,
  source_id: "comic:quiet-city",
  source_type: "comic",
  scope: "item",
  trigger: "manual_item_batch",
  status: "queued",
  progress_percent: 0,
  total_targets: 64,
  processed_targets: 0,
  ready_targets: 0,
  no_text_targets: 0,
  failed_targets: 0,
};

const processingOcrJob: ContentOcrJobResponse = {
  ...queuedOcrJob,
  status: "processing",
  progress_percent: 46,
  processed_targets: 29,
  ready_targets: 25,
  no_text_targets: 2,
  failed_targets: 2,
};

const completedOcrJob: ContentOcrJobResponse = {
  ...queuedOcrJob,
  status: "completed",
  progress_percent: 100,
  processed_targets: 64,
  ready_targets: 64,
};

const cancelledOcrJob: ContentOcrJobResponse = {
  ...processingOcrJob,
  status: "cancelled",
};

const failedOcrJob: ContentOcrJobResponse = {
  ...queuedOcrJob,
  job_id: 2,
  source_id: "comic:completed-reader",
  status: "completed",
  progress_percent: 100,
  total_targets: 18,
  processed_targets: 18,
  failed_targets: 18,
};

type ComicCardFixture = {
  item: (typeof items)[number];
  ocrJob?: ContentOcrJobResponse;
  isStartingOcrJob?: boolean;
};

function ComicCardsFixture({ cards }: { cards: ComicCardFixture[] }) {
  const [jobs, setJobs] = useState(() => cards.map((card) => card.ocrJob));

  const renderCard = (card: ComicCardFixture, index: number) => (
    <ComicLibraryCard
      key={card.item.id}
      item={card.item}
      imageAuthToken={null}
      ocrJob={jobs[index]}
      isStartingOcrJob={card.isStartingOcrJob}
      onOpen={noop}
      onStartOcrJob={() => {
        // The production Scan action is disabled while queued/starting/processing.
        // An enabled scan completes locally; no OCR service or timer runs here.
        const sourceId =
          card.item.source_id ?? `comic:${String(card.item.id ?? "fixture")}`;
        const pageCount = Math.max(0, card.item.page_count ?? 0);
        setJobs((current) =>
          current.map((job, jobIndex) =>
            jobIndex === index
              ? {
                  ...completedOcrJob,
                  job_id: index + 1,
                  source_id: sourceId,
                  total_targets: pageCount,
                  processed_targets: pageCount,
                  ready_targets: pageCount,
                }
              : job,
          ),
        );
      }}
    />
  );

  return (
    <View className="gap-3">
      {cards.map((_, index) =>
        index % 2 === 0 ? (
          <View key={index} className="flex-row gap-3">
            {cards
              .slice(index, index + 2)
              .map((card, offset) => renderCard(card, index + offset))}
          </View>
        ) : null,
      )}
    </View>
  );
}

function ComicLibraryFixture({ cards }: { cards: ComicCardFixture[] }) {
  const [revision, setRevision] = useState(0);
  return (
    <ScrollView contentContainerStyle={{ gap: 12 }}>
      <ComicCardsFixture key={revision} cards={cards} />
      <StyledPressable
        accessibilityRole="button"
        onPress={() => setRevision((current) => current + 1)}
        style={{
          minHeight: 44,
          justifyContent: "center",
          alignSelf: "flex-start",
        }}
      >
        <Text className="text-sm text-text-secondary">Reset preview</Text>
      </StyledPressable>
    </ScrollView>
  );
}

export const CardStates = {
  render: () => (
    <ComicLibraryFixture
      cards={[
        { item: items[0], ocrJob: processingOcrJob },
        { item: items[1] },
        { item: items[2], ocrJob: failedOcrJob },
        { item: items[3] },
      ]}
    />
  ),
};

export const CardStatesDark = {
  ...CardStates,
  parameters: { theme: "dark" },
};

export const OcrStartingState = {
  render: () => (
    <ComicLibraryFixture cards={[{ item: items[0], isStartingOcrJob: true }]} />
  ),
};

export const OcrStartingStateDark = {
  ...OcrStartingState,
  parameters: { theme: "dark" },
};

export const OcrQueuedLight = {
  parameters: { theme: "light" },
  render: () => (
    <ComicLibraryFixture cards={[{ item: items[0], ocrJob: queuedOcrJob }]} />
  ),
};

export const OcrQueuedDark = {
  ...OcrQueuedLight,
  parameters: { theme: "dark" },
};

export const OcrCompletedLight = {
  parameters: { theme: "light" },
  render: () => (
    <ComicLibraryFixture
      cards={[{ item: items[0], ocrJob: completedOcrJob }]}
    />
  ),
};

export const OcrCompletedDark = {
  ...OcrCompletedLight,
  parameters: { theme: "dark" },
};

export const OcrCancelledLight = {
  parameters: { theme: "light" },
  render: () => (
    <ComicLibraryFixture
      cards={[{ item: items[0], ocrJob: cancelledOcrJob }]}
    />
  ),
};

export const OcrCancelledDark = {
  ...OcrCancelledLight,
  parameters: { theme: "dark" },
};

export const OcrFailedLight = {
  parameters: { theme: "light" },
  render: () => (
    <ComicLibraryFixture cards={[{ item: items[2], ocrJob: failedOcrJob }]} />
  ),
};

export const OcrFailedDark = {
  ...OcrFailedLight,
  parameters: { theme: "dark" },
};
