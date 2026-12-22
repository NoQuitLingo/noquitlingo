import React from "react";
import { StyleSheet } from "react-native";
import { fireEvent, screen } from "@testing-library/react-native";
import { renderWithProviders as render } from "../../test/renderWithProviders";
import type { ContentUpload } from "@noquitlingo/api";
import type {
  ContentUploadQueueItem,
  ContentUploadQueueSnapshot,
} from "@noquitlingo/shared";

import { colorTokensByTheme } from "../../styles/tokens";

jest.mock("react-native-svg", () => {
  const ReactRuntime = jest.requireActual<typeof import("react")>("react");
  return {
    __esModule: true,
    default: (props: Record<string, unknown>) =>
      ReactRuntime.createElement("Svg", props),
    Circle: (props: Record<string, unknown>) =>
      ReactRuntime.createElement("Circle", props),
  };
});

jest.mock("lucide-react-native", () => {
  const ReactRuntime = jest.requireActual<typeof import("react")>("react");
  const Icon = (props: Record<string, unknown>) =>
    ReactRuntime.createElement("Icon", props);
  return {
    AlertTriangle: Icon,
    CheckCircle2: Icon,
    FileUp: Icon,
    Pause: Icon,
    Play: Icon,
    RefreshCw: Icon,
    X: Icon,
  };
});

import {
  MobileContentUploadProgressBubbleView,
  MobileContentUploadProgressCard,
} from "./MobileContentUploadProgressBubble";

function item(
  id: string,
  name: string,
  phase: ContentUploadQueueItem["phase"],
  retryable = false,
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
    attempt: 1,
    retryable,
    contentKind: "reading",
    inputKind: "file",
    totalSizeBytes: 128,
    committedSizeBytes: phase === "uploading" ? 64 : 0,
    upload: backendPhase
      ? {
          upload_id: `upload-${id}`,
          asset_id: `asset-${id}`,
          content_kind: "reading",
          status: backendPhase,
          reused: false,
          format: "epub",
          size_bytes: 128,
          title: null,
          item_id: null,
          source_item_id: null,
          original_filename: name,
          error:
            phase === "failed"
              ? { code: "content_upload.index_failed", retryable }
              : null,
          created_at: "2026-09-17T00:00:00Z",
          updated_at: "2026-09-17T00:00:00Z",
        }
      : undefined,
  };
}

function snapshot(
  items: readonly ContentUploadQueueItem[],
): ContentUploadQueueSnapshot {
  const readyCount = items.filter((entry) => entry.phase === "ready").length;
  const failedCount = items.filter((entry) =>
    ["failed", "removed", "expired"].includes(entry.phase),
  ).length;
  const finishedCount = items.filter((entry) =>
    ["ready", "failed", "removed", "expired", "canceled"].includes(entry.phase),
  ).length;
  return {
    items,
    totalCount: items.length,
    activeCount: items.length - finishedCount,
    finishedCount,
    readyCount,
    failedCount,
    isActive: finishedCount < items.length,
  };
}

const noop = () => undefined;

describe("MobileContentUploadProgressBubble", () => {
  it("offers an icon-only picker without a progress animation when a file must be reselected", () => {
    const onReselect = jest.fn();
    render(
      <MobileContentUploadProgressCard
        onChooseFiles={noop}
        onDismiss={noop}
        onReselect={onReselect}
        onRetry={noop}
        snapshot={snapshot([item("book", "Book.epub", "reselect")])}
      />,
    );
    expect(
      screen.queryByTestId("mobile-content-upload-indeterminate", {
        includeHiddenElements: true,
      }),
    ).toBeNull();
    expect(screen.queryByText("Select files")).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Select files" }));
    expect(onReselect).toHaveBeenCalledWith("book");
  });

  it("shows the current filename and preparation phase with one visible batch position", () => {
    render(
      <MobileContentUploadProgressCard
        onChooseFiles={noop}
        onDismiss={noop}
        onRetry={noop}
        snapshot={snapshot([
          item("ready", "First Book.epub", "ready"),
          item("active", "Current Book.epub", "indexing"),
          item("waiting", "Next Book.pdf", "waiting"),
        ])}
      />,
    );

    expect(screen.getByText("Current Book.epub")).toBeTruthy();
    expect(screen.getByText("Preparing for reading · 2/3")).toBeVisible();
    expect(screen.getByLabelText("Current Book.epub")).toHaveAccessibilityValue(
      {
        text: "Preparing for reading · 2/3",
      },
    );
    expect(
      screen.queryByText("2/3", { includeHiddenElements: true }),
    ).toBeNull();
    expect(
      screen.getByTestId("mobile-content-upload-indeterminate", {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByLabelText("Dismiss upload status")).toBeNull();
  });

  it("does not turn transferred bytes or preparation stages into completed work", () => {
    const active = {
      ...item("book", "Book.epub", "uploading"),
      committedSizeBytes: 128,
    };
    const card = (entry: ContentUploadQueueItem) => (
      <MobileContentUploadProgressCard
        onChooseFiles={noop}
        onDismiss={noop}
        onRetry={noop}
        snapshot={snapshot([entry])}
      />
    );
    const view = render(card(active));
    expect(screen.queryByText("Uploading · 100%")).toBeNull();
    expect(screen.getByLabelText("Book.epub")).toHaveAccessibilityValue({
      text: "Uploading · 100%",
    });
    expect(
      screen.queryByTestId("mobile-content-upload-complete-icon", {
        includeHiddenElements: true,
      }),
    ).toBeNull();
    for (const entry of [
      { ...active, totalSizeBytes: 0 },
      item("book", "Book.epub", "checking"),
      item("book", "Book.epub", "indexing"),
    ]) {
      view.rerender(card(entry));
      expect(
        screen.getByTestId("mobile-content-upload-indeterminate", {
          includeHiddenElements: true,
        }),
      ).toBeTruthy();
      expect(screen.queryByText(/%/)).toBeNull();
      expect(
        screen.queryByTestId("mobile-content-upload-complete-icon", {
          includeHiddenElements: true,
        }),
      ).toBeNull();
    }
    view.rerender(card(item("book", "Book.epub", "ready")));
    expect(screen.getByText("Files added")).toBeTruthy();
    expect(
      screen.getByTestId("mobile-content-upload-complete-icon", {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
  });

  it("uses the same neutral completion treatment as desktop", () => {
    render(
      <MobileContentUploadProgressCard
        onChooseFiles={noop}
        onDismiss={noop}
        onRetry={noop}
        snapshot={snapshot([item("ready", "Finished Book.epub", "ready")])}
      />,
    );

    expect(screen.getByText("Files added")).toBeTruthy();
    expect(
      screen.getByTestId("mobile-content-upload-complete-icon", {
        includeHiddenElements: true,
      }).props.color,
    ).toBe(colorTokensByTheme.light.text.primary);
    expect(
      screen.queryByTestId("mobile-content-upload-progress-ring", {
        includeHiddenElements: true,
      }),
    ).toBeNull();
  });

  it.each([
    ["canceled"],
    ["ready", "canceled"],
    ["canceled", "ready"],
  ] as const)("treats a canceled batch neutrally: %j", (...phases) => {
    const dismiss = jest.fn();
    render(
      <MobileContentUploadProgressCard
        onChooseFiles={noop}
        onDismiss={dismiss}
        onRetry={noop}
        snapshot={snapshot(
          phases.map((phase, index) =>
            item(String(index), `Book ${index}`, phase),
          ),
        )}
      />,
    );
    expect(screen.getByText(/^Canceled/)).toBeTruthy();
    expect(screen.queryByText("Files added")).toBeNull();
    expect(screen.queryByText("Try again")).toBeNull();
    expect(screen.queryByText("Try another file")).toBeNull();
    expect(
      screen.getByTestId("mobile-content-upload-canceled-icon", {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
    expect(
      screen.queryByTestId("mobile-content-upload-failed-icon", {
        includeHiddenElements: true,
      }),
    ).toBeNull();
    expect(
      screen.queryByTestId("mobile-content-upload-complete-icon", {
        includeHiddenElements: true,
      }),
    ).toBeNull();
    fireEvent.press(screen.getByLabelText("Dismiss upload status"));
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it("keeps a real failure visible before a canceled item", () => {
    render(
      <MobileContentUploadProgressCard
        onChooseFiles={noop}
        onDismiss={noop}
        onRetry={noop}
        snapshot={snapshot([
          item("canceled", "Canceled book.zip", "canceled"),
          item("failed", "Failed book.epub", "failed", true),
        ])}
      />,
    );
    expect(screen.getByText("Failed book.epub")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Retry uploading Failed book.epub" }),
    ).toBeTruthy();
    expect(screen.queryByText(/^Canceled$/)).toBeNull();
  });

  it("keeps retry and dismissal actions in the floating failure card", () => {
    const retry = jest.fn();
    const dismiss = jest.fn();
    render(
      <MobileContentUploadProgressCard
        onChooseFiles={noop}
        onDismiss={dismiss}
        onRetry={retry}
        snapshot={snapshot([
          item("failed", "Weekend Reader.epub", "failed", true),
        ])}
      />,
    );

    expect(screen.queryByText(/^try again$/i)).toBeNull();
    fireEvent.press(
      screen.getByRole("button", {
        name: "Retry uploading Weekend Reader.epub",
      }),
    );
    expect(retry).toHaveBeenCalledWith("failed");
    fireEvent.press(screen.getByLabelText("Dismiss upload status"));
    expect(dismiss).toHaveBeenCalledTimes(1);
  });

  it("offers icon-only Cancel during onboarding book transfer until the server starts processing", () => {
    const cancel = jest.fn();
    const card = (phase: ContentUploadQueueItem["phase"]) => (
      <MobileContentUploadProgressCard
        inline
        onCancelReadingBatch={cancel}
        onChooseFiles={noop}
        onDismiss={noop}
        onPause={noop}
        onRetry={noop}
        snapshot={snapshot([item("book", "Book.epub", phase)])}
      />
    );
    const view = render(card("uploading"));

    expect(screen.queryByRole("button", { name: "Pause" })).toBeNull();
    const cancelButton = screen.getByRole("button", { name: "Cancel" });
    expect(screen.queryByText("Cancel")).toBeNull();
    expect(
      StyleSheet.flatten(cancelButton.props.style).borderWidth,
    ).toBeUndefined();
    fireEvent.press(cancelButton);
    expect(cancel).toHaveBeenCalledWith("book");

    view.rerender(card("validating"));
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
  });

  it("shows byte progress and pause/cancel controls for an audiobook", () => {
    const pause = jest.fn();
    const cancel = jest.fn();
    const active = {
      ...item("audio", "Chapter.mp3", "uploading"),
      contentKind: "audiobook" as const,
    };
    render(
      <MobileContentUploadProgressCard
        onCancel={cancel}
        onChooseFiles={noop}
        onDismiss={noop}
        onPause={pause}
        onRetry={noop}
        snapshot={snapshot([active])}
      />,
    );

    expect(screen.queryByText("Uploading · 50%")).toBeNull();
    expect(screen.getByLabelText("Chapter.mp3")).toHaveAccessibilityValue({
      text: "Uploading · 50%",
    });
    expect(
      screen.getByTestId("mobile-content-upload-progress-ring", {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Pause"));
    fireEvent.press(screen.getByLabelText("Cancel"));
    expect(pause).toHaveBeenCalledWith("audio");
    expect(cancel).toHaveBeenCalledWith("audio");
  });

  it("positions the bubble above bottom chrome and keeps it right-aligned", () => {
    render(
      <MobileContentUploadProgressBubbleView
        bottomOffset={84}
        onChooseFiles={noop}
        onDismiss={noop}
        onRetry={noop}
        safeAreaBottom={24}
        snapshot={snapshot([item("active", "Book.epub", "uploading")])}
      />,
    );

    expect(
      StyleSheet.flatten(
        screen.getByTestId("mobile-content-upload-progress-root").props.style,
      ),
    ).toMatchObject({
      alignItems: "flex-end",
      bottom: 84,
      end: 12,
      position: "absolute",
      start: 12,
    });
  });
});
