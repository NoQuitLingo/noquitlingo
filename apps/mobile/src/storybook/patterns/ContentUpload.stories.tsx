import { StyleSheet, Text, View } from "react-native";
import type { ContentUpload } from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import type {
  ContentUploadQueueItem,
  ContentUploadQueueSnapshot,
} from "@lumoralingo/shared";

import { MobileLibraryToolbar } from "../../components/library/MobileLibraryToolbar";
import { NativeNoticeCard, SurfaceCard } from "../../components/ui";
import { MobileContentUploadProgressCard } from "../../features/content-upload/MobileContentUploadProgressBubble";
import { MobileLibraryUploadTabIconView } from "../../features/content-upload/MobileLibraryUploadTabIcon";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const meta = {
  title: "Patterns/Mobile/Content Upload",
};

export default meta;

const noop = () => {};

type UploadItemOptions = {
  retryable?: boolean;
  errorCode?: string;
};

function upload(
  status: ContentUpload["status"],
  itemId: string,
  options: UploadItemOptions = {},
): ContentUpload {
  return {
    upload_id: `upload-${itemId}`,
    asset_id: `asset-${itemId}`,
    content_kind: "reading",
    status,
    reused: false,
    format: "epub",
    size_bytes: 4_194_304,
    title: null,
    item_id: null,
    source_item_id: null,
    original_filename: `${itemId}.epub`,
    error: options.errorCode
      ? { code: options.errorCode, retryable: Boolean(options.retryable) }
      : null,
    created_at: "2026-09-17T00:00:00Z",
    updated_at: "2026-09-17T00:00:00Z",
  };
}

function queueItem(
  id: string,
  name: string,
  phase: ContentUploadQueueItem["phase"],
  options: UploadItemOptions = {},
): ContentUploadQueueItem {
  const backendPhase: ContentUpload["status"] | null = [
    "queued",
    "validating",
    "indexing",
    "ready",
    "failed",
    "removed",
  ].includes(phase)
    ? (phase as ContentUpload["status"])
    : null;
  return {
    id,
    name,
    phase,
    attempt: options.retryable ? 2 : 1,
    retryable: Boolean(options.retryable),
    contentKind: "reading",
    inputKind: "file",
    totalSizeBytes: 4_194_304,
    committedSizeBytes: phase === "uploading" ? 2_097_152 : 0,
    upload: backendPhase ? upload(backendPhase, id, options) : undefined,
  };
}

function queueSnapshot(
  items: readonly ContentUploadQueueItem[],
): ContentUploadQueueSnapshot {
  const readyCount = items.filter((item) => item.phase === "ready").length;
  const failedCount = items.filter((item) =>
    ["failed", "removed", "canceled", "expired"].includes(item.phase),
  ).length;
  const finishedCount = readyCount + failedCount;
  const activeCount = items.length - finishedCount;
  return {
    items,
    totalCount: items.length,
    activeCount,
    finishedCount,
    readyCount,
    failedCount,
    isActive: activeCount > 0,
  };
}

const multipleFilesUploading = queueSnapshot([
  queueItem("reader", "Patient Listening.epub", "ready"),
  queueItem("reference", "English Reference Notes.pdf", "indexing"),
  queueItem("classic", "A Very Long Classic Novel Filename.azw3", "waiting"),
  queueItem("practice", "Practice Stories.mobi", "waiting"),
]);

const uploadComplete = queueSnapshot([
  queueItem("reader", "Patient Listening.epub", "ready"),
  queueItem("reference", "English Reference Notes.pdf", "ready"),
  queueItem("classic", "Classic Novel.azw3", "ready"),
]);

const retryableFailure = queueSnapshot([
  queueItem("retry", "Weekend Reader.epub", "failed", {
    retryable: true,
    errorCode: "content_upload.index_failed",
  }),
]);

const replacementFailure = queueSnapshot([
  queueItem("protected", "Protected Edition.epub", "failed", {
    errorCode: "content_upload.protected_file",
  }),
]);

const partialSuccess = queueSnapshot([
  queueItem("ready", "Short Stories.epub", "ready"),
  queueItem("failed", "Damaged Reference.pdf", "failed", {
    retryable: true,
    errorCode: "content_upload.index_failed",
  }),
]);

function audiobookSnapshot(
  phase: ContentUploadQueueItem["phase"],
): ContentUploadQueueSnapshot {
  return queueSnapshot([
    {
      ...queueItem("audiobook", "Listening Practice.m4b", phase),
      contentKind: "audiobook",
      totalSizeBytes: 536_870_912,
      committedSizeBytes: ["uploading", "paused"].includes(phase)
        ? 201_326_592
        : 536_870_912,
    },
  ]);
}

function UploadScreenPreview({
  snapshot,
}: {
  snapshot?: ContentUploadQueueSnapshot;
}) {
  return (
    <View className="gap-3">
      <MobileLibraryToolbar
        addAction={{ accessibilityLabel: "Add files", onPress: noop }}
        onRefresh={noop}
        search={{ noun: "books", onChange: noop, query: "" }}
      />
      <SurfaceCard variant="subtle" className="gap-2">
        <Text className="text-text-primary text-base font-bold">
          Local books stay available
        </Text>
        <Text className="text-text-secondary text-sm leading-5">
          Upload progress floats above the bottom chrome without replacing the
          Library header or shelf.
        </Text>
      </SurfaceCard>
      {snapshot ? (
        <View style={storyStyles.uploadBubbleRow}>
          <MobileContentUploadProgressCard
            onCancel={noop}
            onChooseFiles={noop}
            onDismiss={noop}
            onPause={noop}
            onReselect={noop}
            onResume={noop}
            onRetry={noop}
            snapshot={snapshot}
          />
        </View>
      ) : null}
    </View>
  );
}

function TabIndicatorPreview() {
  const { colors } = useMobileTheme();
  const states = [
    { label: "Idle", hasFailures: false },
    { label: "Needs attention", hasFailures: true },
  ];

  return (
    <SurfaceCard variant="default" className="gap-2">
      <Text className="mb-2 text-text-primary text-base font-bold">
        Library tab states
      </Text>
      {states.map((state) => (
        <View
          key={state.label}
          style={[
            storyStyles.tabStateRow,
            {
              backgroundColor: colors.surface.raised,
              borderColor: colors.border.default,
            },
          ]}
        >
          <Text className="text-text-secondary text-sm font-semibold">
            {state.label}
          </Text>
          <View className="items-center gap-1">
            <MobileLibraryUploadTabIconView
              color={colors.text.primary}
              size={20}
              hasFailures={state.hasFailures}
            />
            <Text className="text-text-muted text-[10px]">Library</Text>
          </View>
        </View>
      ))}
    </SurfaceCard>
  );
}

const storyStyles = StyleSheet.create({
  uploadBubbleRow: {
    alignItems: "flex-end",
    marginTop: 12,
    width: "100%",
  },
  tabStateRow: {
    alignItems: "center",
    borderRadius: 12,
    borderWidth: 1,
    flexDirection: "row",
    justifyContent: "space-between",
    minHeight: 56,
    paddingHorizontal: 16,
  },
});

const unsupportedNotice = {
  id: 1,
  message: describeMessage("sources:uploads.selection.unsupported"),
  tone: "warning" as const,
  durationMs: 60_000,
};

export const FilePickerIdle = {
  render: () => <UploadScreenPreview />,
};

export const MultipleFilesUploading = {
  render: () => <UploadScreenPreview snapshot={multipleFilesUploading} />,
};

export const MultipleFilesUploadingDark = {
  ...MultipleFilesUploading,
  parameters: { theme: "dark" },
};

export const AudiobookUploading = {
  render: () => (
    <UploadScreenPreview snapshot={audiobookSnapshot("uploading")} />
  ),
};

export const AudiobookPaused = {
  render: () => <UploadScreenPreview snapshot={audiobookSnapshot("paused")} />,
};

export const AudiobookChecking = {
  render: () => (
    <UploadScreenPreview snapshot={audiobookSnapshot("checking")} />
  ),
};

export const AudiobookReselect = {
  render: () => (
    <UploadScreenPreview snapshot={audiobookSnapshot("reselect")} />
  ),
};

export const AudiobookExpired = {
  render: () => <UploadScreenPreview snapshot={audiobookSnapshot("expired")} />,
};

export const UploadComplete = {
  render: () => <UploadScreenPreview snapshot={uploadComplete} />,
};

export const RetryableFailure = {
  render: () => <UploadScreenPreview snapshot={retryableFailure} />,
};

export const ChooseReplacementFailure = {
  render: () => <UploadScreenPreview snapshot={replacementFailure} />,
};

export const PartialSuccess = {
  render: () => <UploadScreenPreview snapshot={partialSuccess} />,
};

export const LibraryTabIndicators = {
  render: () => <TabIndicatorPreview />,
};

export const LibraryTabIndicatorsDark = {
  ...LibraryTabIndicators,
  parameters: { theme: "dark" },
};

export const UnsupportedFileSelection = {
  render: () => (
    <View className="gap-4">
      <SurfaceCard variant="subtle" className="gap-2">
        <Text className="text-text-primary text-base font-bold">
          Unsupported selection
        </Text>
        <Text className="text-text-secondary text-sm leading-5">
          The picker stays available while the notice explains the next action.
        </Text>
      </SurfaceCard>
      <View className="items-center">
        <NativeNoticeCard notice={unsupportedNotice} onPress={noop} />
      </View>
    </View>
  ),
};
