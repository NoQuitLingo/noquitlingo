import { useState } from "react";
import { StyleSheet, Text, View } from "react-native";
import { RotateCcw } from "lucide-react-native";
import type { ContentUpload } from "@lumoralingo/api";
import { message as describeMessage } from "@lumoralingo/i18n";
import { useI18n } from "@lumoralingo/i18n/react";
import type {
  ContentUploadDestinationChoice,
  ContentUploadQueueItem,
  ContentUploadQueueSnapshot,
} from "@lumoralingo/shared";

import { MobileLibraryToolbar } from "../../components/library/MobileLibraryToolbar";
import { IconButton, NativeNoticeCard, SurfaceCard } from "../../components/ui";
import { MobileContentUploadDestinationSheet } from "../../features/content-upload/MobileContentUploadDestinationSheet";
import { MobileContentUploadProgressCard } from "../../features/content-upload/MobileContentUploadProgressBubble";
import { MobileLibraryUploadTabIconView } from "../../features/content-upload/MobileLibraryUploadTabIcon";
import { useMobileTheme } from "../../theme/mobileThemeContext";

const meta = {
  title: "Patterns/Mobile/Content Upload",
  parameters: { layout: "fullscreen" },
};

export default meta;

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
    ["failed", "removed", "expired"].includes(item.phase),
  ).length;
  const finishedCount =
    readyCount +
    failedCount +
    items.filter((item) => item.phase === "canceled").length;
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

const pausedComic = queueSnapshot([
  {
    ...queueItem("comic", "Illustrated Adventures.cbz", "paused"),
    contentKind: "comic",
    totalSizeBytes: 268_435_456,
    committedSizeBytes: 100_663_296,
  },
]);

const canceledAudiobook = audiobookSnapshot("canceled");
const canceledComic = queueSnapshot(
  pausedComic.items.map((item) => ({ ...item, phase: "canceled" })),
);
// A real failure takes precedence over cancellation in the production card.
// Keep this batch settled without failures so its canceled 2/2 status is visible.
const completedAndCanceled = queueSnapshot([
  queueItem("reader", "Patient Listening.epub", "ready"),
  ...canceledComic.items,
]);
const replacementComplete = queueSnapshot([
  queueItem("replacement", "Practice Reader.epub", "ready"),
]);

const ambiguousEpubChoices: readonly ContentUploadDestinationChoice[] = [
  {
    id: 1,
    name: "Illustrated Adventures.epub",
    destinations: ["reading", "comic"],
    selected: null,
  },
];

const ambiguousZipChoices: readonly ContentUploadDestinationChoice[] = [
  {
    id: 2,
    name: "Weekend Collection.zip",
    destinations: ["audiobook", "comic"],
    selected: null,
  },
];

const readyDestinationChoices: readonly ContentUploadDestinationChoice[] = [
  { ...ambiguousEpubChoices[0]!, selected: "comic" },
  { ...ambiguousZipChoices[0]!, selected: "audiobook" },
];

function UploadDestinationPreview({
  initialChoices,
}: {
  initialChoices: readonly ContentUploadDestinationChoice[];
}) {
  const { t } = useI18n();
  const [choices, setChoices] =
    useState<readonly ContentUploadDestinationChoice[]>(initialChoices);

  // Only control the fixture; no upload queue or picker transport is mounted.
  return (
    <View style={storyStyles.destinationPreview}>
      <MobileLibraryToolbar
        addAction={{
          accessibilityLabel: t("sources:uploads.actions.chooseFiles"),
          onPress: () => setChoices(initialChoices),
        }}
      />
      <MobileContentUploadDestinationSheet
        choices={choices}
        canConfirm={
          choices.length > 0 &&
          choices.every((choice) => choice.selected !== null)
        }
        onChoose={(id, destination) =>
          setChoices((current) =>
            current.map((choice) =>
              choice.id === id ? { ...choice, selected: destination } : choice,
            ),
          )
        }
        onConfirm={() => setChoices([])}
        onCancel={() => setChoices([])}
      />
    </View>
  );
}

function FixtureReset({
  label,
  onPress,
}: {
  label: string;
  onPress: () => void;
}) {
  const { colors } = useMobileTheme();
  return (
    <View className="flex-row items-center gap-2">
      <IconButton
        accessibilityLabel={label}
        icon={<RotateCcw color={colors.text.secondary} size={16} />}
        onPress={onPress}
      />
      <Text className="text-text-secondary text-sm">{label}</Text>
    </View>
  );
}

function UploadScreenPreview({
  snapshot: initialSnapshot,
}: {
  snapshot?: ContentUploadQueueSnapshot;
}) {
  // Frozen presentation snapshots; no picker transport or queue is mounted.
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const changePhase = (id: string, phase: ContentUploadQueueItem["phase"]) => {
    setSnapshot((current) =>
      current
        ? queueSnapshot(
            current.items.map((item) =>
              item.id === id
                ? {
                    ...item,
                    phase,
                    retryable: false,
                    failure: undefined,
                    upload: undefined,
                  }
                : item,
            ),
          )
        : current,
    );
  };
  const chooseFiles = () => setSnapshot(replacementComplete);

  return (
    <View style={storyStyles.screenPreview}>
      <FixtureReset
        label="Reset example"
        onPress={() => setSnapshot(initialSnapshot)}
      />
      <MobileLibraryToolbar
        addAction={{ accessibilityLabel: "Add files", onPress: chooseFiles }}
      />
      <SurfaceCard variant="subtle" className="gap-2">
        <Text className="text-text-primary text-base font-bold">
          Recently added
        </Text>
        <Text className="text-text-secondary text-sm leading-5">
          Patient Listening
        </Text>
      </SurfaceCard>
      {snapshot ? (
        <View style={storyStyles.uploadBubbleRow}>
          <MobileContentUploadProgressCard
            onCancel={(id) => changePhase(id, "canceled")}
            onChooseFiles={chooseFiles}
            onDismiss={() => setSnapshot(undefined)}
            onPause={(id) => changePhase(id, "paused")}
            onReselect={(id) => changePhase(id, "uploading")}
            onResume={(id) => changePhase(id, "uploading")}
            onRetry={(id) => changePhase(id, "ready")}
            snapshot={snapshot}
          />
        </View>
      ) : null}
    </View>
  );
}

function UnsupportedSelectionPreview() {
  const [visible, setVisible] = useState(true);
  return (
    <View className="gap-4">
      <FixtureReset label="Replay notice" onPress={() => setVisible(true)} />
      <MobileLibraryToolbar
        addAction={{
          accessibilityLabel: "Add files",
          onPress: () => setVisible(false),
        }}
      />
      {visible ? (
        <View className="items-center">
          <NativeNoticeCard
            notice={unsupportedNotice}
            onPress={() => setVisible(false)}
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
  screenPreview: {
    flex: 1,
    gap: 12,
    padding: 16,
  },
  destinationPreview: {
    flex: 1,
    padding: 16,
  },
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
  // NativeNoticeCard has no auto-dismiss timer; only the app-level host does.
  durationMs: 4_500,
};

export const AmbiguousEpubLight = {
  parameters: { layout: "fullscreen", theme: "light" },
  render: () => (
    <UploadDestinationPreview initialChoices={ambiguousEpubChoices} />
  ),
};

export const AmbiguousEpubDark = {
  ...AmbiguousEpubLight,
  parameters: { layout: "fullscreen", theme: "dark" },
};

export const AmbiguousZipLight = {
  parameters: { layout: "fullscreen", theme: "light" },
  render: () => (
    <UploadDestinationPreview initialChoices={ambiguousZipChoices} />
  ),
};

export const AmbiguousZipDark = {
  ...AmbiguousZipLight,
  parameters: { layout: "fullscreen", theme: "dark" },
};

export const DestinationsReadyLight = {
  parameters: { layout: "fullscreen", theme: "light" },
  render: () => (
    <UploadDestinationPreview initialChoices={readyDestinationChoices} />
  ),
};

export const DestinationsReadyDark = {
  ...DestinationsReadyLight,
  parameters: { layout: "fullscreen", theme: "dark" },
};

export const ComicPausedLight = {
  parameters: { theme: "light" },
  render: () => <UploadScreenPreview snapshot={pausedComic} />,
};

export const ComicPausedDark = {
  ...ComicPausedLight,
  parameters: { theme: "dark" },
};

export const AudiobookCanceledLight = {
  parameters: { theme: "light" },
  render: () => <UploadScreenPreview snapshot={canceledAudiobook} />,
};

export const AudiobookCanceledDark = {
  ...AudiobookCanceledLight,
  parameters: { theme: "dark" },
};

export const ComicCanceledLight = {
  parameters: { theme: "light" },
  render: () => <UploadScreenPreview snapshot={canceledComic} />,
};

export const ComicCanceledDark = {
  ...ComicCanceledLight,
  parameters: { theme: "dark" },
};

export const CompletedAndCanceledLight = {
  parameters: { theme: "light" },
  render: () => <UploadScreenPreview snapshot={completedAndCanceled} />,
};

export const CompletedAndCanceledDark = {
  ...CompletedAndCanceledLight,
  parameters: { theme: "dark" },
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
  parameters: { layout: "padded", theme: "light" },
  render: () => <TabIndicatorPreview />,
};

export const LibraryTabIndicatorsDark = {
  ...LibraryTabIndicators,
  parameters: { layout: "padded", theme: "dark" },
};

export const UnsupportedFileSelection = {
  parameters: { layout: "padded", theme: "light" },
  render: () => <UnsupportedSelectionPreview />,
};

export const UnsupportedFileSelectionDark = {
  ...UnsupportedFileSelection,
  parameters: { layout: "padded", theme: "dark" },
};
