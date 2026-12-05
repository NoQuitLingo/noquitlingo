import { useState, type ReactNode } from "react";
import type { Meta, StoryObj } from "@storybook/react-vite";
import type { ContentUpload } from "@lumoralingo/api";
import type {
  ContentUploadDestinationChoice,
  ContentUploadQueueItem,
  ContentUploadQueueSnapshot,
} from "@lumoralingo/shared";
import { Button } from "../../components/ui";
import { ContentUploadDestinationDialog } from "../../features/content-upload/ContentUploadDestinationDialog";
import { useStoryPortalTheme } from "../useStoryPortalTheme";
import {
  ContentUploadDropOverlay,
  ContentUploadNoticeStack,
  ContentUploadProgressPanel,
  ContentUploadUnsupportedNotice,
  WebContentUploadPickerButton,
} from "../../features/content-upload/ContentUploadExperience";

const meta = {
  title: "Patterns/Web/Content Upload",
  parameters: {
    layout: "fullscreen",
    docs: { story: { inline: false, height: "680px" } },
  },
} satisfies Meta;

export default meta;
type Story = StoryObj<typeof meta>;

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

const fileTransferUploading = queueSnapshot([
  queueItem("transfer", "Patient Listening.epub", "uploading"),
]);

const serverQueued = queueSnapshot([
  queueItem("queued", "English Reference Notes.pdf", "queued"),
]);

const fileValidation = queueSnapshot([
  queueItem("validation", "Classic Novel.azw3", "validating"),
]);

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
  queueItem("removed", "Removed By Administrator.azw", "removed", {
    errorCode: "content_upload.removed_by_admin",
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
// A real failure takes precedence over cancellation in the production panel.
// This settled batch keeps the canceled item and its 2/2 position observable.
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
  const [choices, setChoices] =
    useState<readonly ContentUploadDestinationChoice[]>(initialChoices);
  useStoryPortalTheme();

  // Only control the fixture; no upload queue or picker transport is mounted.
  return (
    <div className="p-6">
      <WebContentUploadPickerButton
        onClick={() => setChoices(initialChoices)}
      />
      <ContentUploadDestinationDialog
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
    </div>
  );
}

function LibraryBackdrop({
  actions,
  children,
  onChooseFiles = () => undefined,
}: {
  actions?: ReactNode;
  children?: ReactNode;
  onChooseFiles?: () => void;
}) {
  return (
    <div className="min-h-screen bg-surface-canvas px-5 py-6 md:px-10 lg:bg-surface-desktopCanvas">
      <div className="mx-auto max-w-6xl">
        <header className="flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-semibold uppercase tracking-[0.18em] text-text-muted">
              Library
            </p>
            <h1 className="mt-2 font-serif text-3xl font-bold text-text-primary">
              Books
            </h1>
            <p className="mt-2 max-w-xl text-sm leading-6 text-text-secondary">
              Add learning files, then keep working while they are checked and
              prepared for reading.
            </p>
          </div>
          <div className="flex flex-wrap items-center justify-end gap-2">
            {actions}
            <WebContentUploadPickerButton onClick={onChooseFiles} />
          </div>
        </header>
        <div className="mt-8 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {["Recently added", "Reading", "Reference"].map((label) => (
            <div
              key={label}
              className="h-44 rounded-2xl border border-border-default bg-surface-card p-5 shadow-soft"
            >
              <div className="h-20 rounded-xl bg-surface-raised" />
              <p className="mt-4 text-sm font-semibold text-text-primary">
                {label}
              </p>
            </div>
          ))}
        </div>
      </div>
      {children}
    </div>
  );
}

function UploadProgressPreview({
  snapshot: initialSnapshot,
}: {
  snapshot: ContentUploadQueueSnapshot;
}) {
  // These presentation snapshots change only through explicit local actions.
  const [snapshot, setSnapshot] = useState(initialSnapshot);
  const changePhase = (id: string, phase: ContentUploadQueueItem["phase"]) => {
    setSnapshot((current) =>
      queueSnapshot(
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
      ),
    );
    return true;
  };
  const chooseFiles = () => setSnapshot(replacementComplete);

  return (
    <LibraryBackdrop
      actions={
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setSnapshot(initialSnapshot)}
        >
          Reset example
        </Button>
      }
      onChooseFiles={chooseFiles}
    >
      <ContentUploadNoticeStack>
        <ContentUploadProgressPanel
          cancel={async (id) => changePhase(id, "canceled")}
          clearSettled={() => setSnapshot(queueSnapshot([]))}
          openFilePicker={chooseFiles}
          pause={(id) => changePhase(id, "paused")}
          reselect={(id) => changePhase(id, "uploading")}
          resume={(id) => changePhase(id, "uploading")}
          retry={(id) => changePhase(id, "ready")}
          snapshot={snapshot}
        />
      </ContentUploadNoticeStack>
    </LibraryBackdrop>
  );
}

function UnsupportedSelectionPreview() {
  const [visible, setVisible] = useState(true);
  return (
    <LibraryBackdrop
      actions={
        <Button variant="secondary" size="sm" onClick={() => setVisible(true)}>
          Replay notice
        </Button>
      }
      onChooseFiles={() => setVisible(false)}
    >
      <ContentUploadNoticeStack>
        {visible ? (
          <ContentUploadUnsupportedNotice
            comicsEnabled
            onChooseAnother={() => setVisible(false)}
            onDismiss={() => setVisible(false)}
          />
        ) : null}
      </ContentUploadNoticeStack>
    </LibraryBackdrop>
  );
}

export const AmbiguousEpubLight: Story = {
  parameters: { theme: "light" },
  render: () => (
    <UploadDestinationPreview initialChoices={ambiguousEpubChoices} />
  ),
};

export const AmbiguousEpubDark: Story = {
  ...AmbiguousEpubLight,
  parameters: { theme: "dark" },
};

export const AmbiguousZipLight: Story = {
  parameters: { theme: "light" },
  render: () => (
    <UploadDestinationPreview initialChoices={ambiguousZipChoices} />
  ),
};

export const AmbiguousZipDark: Story = {
  ...AmbiguousZipLight,
  parameters: { theme: "dark" },
};

export const DestinationsReadyLight: Story = {
  parameters: { theme: "light" },
  render: () => (
    <UploadDestinationPreview initialChoices={readyDestinationChoices} />
  ),
};

export const DestinationsReadyDark: Story = {
  ...DestinationsReadyLight,
  parameters: { theme: "dark" },
};

export const ComicPausedLight: Story = {
  parameters: { theme: "light" },
  render: () => <UploadProgressPreview snapshot={pausedComic} />,
};

export const ComicPausedDark: Story = {
  ...ComicPausedLight,
  parameters: { theme: "dark" },
};

export const AudiobookCanceledLight: Story = {
  parameters: { theme: "light" },
  render: () => <UploadProgressPreview snapshot={canceledAudiobook} />,
};

export const AudiobookCanceledDark: Story = {
  ...AudiobookCanceledLight,
  parameters: { theme: "dark" },
};

export const ComicCanceledLight: Story = {
  parameters: { theme: "light" },
  render: () => <UploadProgressPreview snapshot={canceledComic} />,
};

export const ComicCanceledDark: Story = {
  ...ComicCanceledLight,
  parameters: { theme: "dark" },
};

export const CompletedAndCanceledLight: Story = {
  parameters: { theme: "light" },
  render: () => <UploadProgressPreview snapshot={completedAndCanceled} />,
};

export const CompletedAndCanceledDark: Story = {
  ...CompletedAndCanceledLight,
  parameters: { theme: "dark" },
};

export const DragBeforeRelease: Story = {
  render: () => (
    <LibraryBackdrop>
      <ContentUploadDropOverlay />
    </LibraryBackdrop>
  ),
};

export const DragBeforeReleaseDark: Story = {
  ...DragBeforeRelease,
  parameters: { layout: "fullscreen", theme: "dark" },
};

export const FileTransferUploading: Story = {
  render: () => <UploadProgressPreview snapshot={fileTransferUploading} />,
};

export const AudiobookUploading: Story = {
  render: () => (
    <UploadProgressPreview snapshot={audiobookSnapshot("uploading")} />
  ),
};

export const AudiobookPaused: Story = {
  render: () => (
    <UploadProgressPreview snapshot={audiobookSnapshot("paused")} />
  ),
};

export const AudiobookChecking: Story = {
  render: () => (
    <UploadProgressPreview snapshot={audiobookSnapshot("checking")} />
  ),
};

export const AudiobookReselect: Story = {
  render: () => (
    <UploadProgressPreview snapshot={audiobookSnapshot("reselect")} />
  ),
};

export const AudiobookExpired: Story = {
  render: () => (
    <UploadProgressPreview snapshot={audiobookSnapshot("expired")} />
  ),
};

export const WaitingForServerProcessing: Story = {
  render: () => <UploadProgressPreview snapshot={serverQueued} />,
};

export const CheckingFile: Story = {
  render: () => <UploadProgressPreview snapshot={fileValidation} />,
};

export const MultipleFilesUploading: Story = {
  render: () => <UploadProgressPreview snapshot={multipleFilesUploading} />,
};

export const MultipleFilesUploadingDark: Story = {
  parameters: { theme: "dark" },
  render: () => <UploadProgressPreview snapshot={multipleFilesUploading} />,
};

export const UploadComplete: Story = {
  render: () => <UploadProgressPreview snapshot={uploadComplete} />,
};

export const RetryableFailure: Story = {
  render: () => <UploadProgressPreview snapshot={retryableFailure} />,
};

export const ChooseReplacementFailure: Story = {
  render: () => <UploadProgressPreview snapshot={replacementFailure} />,
};

export const PartialSuccess: Story = {
  render: () => <UploadProgressPreview snapshot={partialSuccess} />,
};

export const UnsupportedFileSelection: Story = {
  render: () => <UnsupportedSelectionPreview />,
};

export const UnsupportedFileSelectionDark: Story = {
  parameters: { theme: "dark" },
  render: () => <UnsupportedSelectionPreview />,
};
