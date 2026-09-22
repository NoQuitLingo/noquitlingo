import React from "react";
import { Dimensions } from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native";
import type { NativeBottomSheetProps } from "../../../components/ui/NativeBottomSheet.types";

const mockPreviewFeed = jest.fn();
const mockSubscribeFeed = jest.fn();

jest.mock("@lumoralingo/api", () => {
  const actual =
    jest.requireActual<typeof import("@lumoralingo/api")>("@lumoralingo/api");
  return {
    ...actual,
    audiobookApi: {
      ...actual.audiobookApi,
      previewFeed: (...args: unknown[]) => mockPreviewFeed(...args),
      subscribeFeed: (...args: unknown[]) => mockSubscribeFeed(...args),
    },
  };
});

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, right: 0, bottom: 24, left: 0 }),
}));

jest.mock("lucide-react-native", () => {
  const ReactRuntime = jest.requireActual<typeof import("react")>("react");
  const Icon = (props: Record<string, unknown>) =>
    ReactRuntime.createElement("Icon", props);
  return {
    BookOpen: Icon,
    ChevronLeft: Icon,
    ChevronRight: Icon,
    Eye: Icon,
    FileUp: Icon,
    Rss: Icon,
    X: Icon,
  };
});

jest.mock("../../../components/ui/NativeBottomSheet", () => {
  const ReactRuntime = jest.requireActual<typeof import("react")>("react");
  const ReactNative =
    jest.requireActual<typeof import("react-native")>("react-native");
  return {
    NativeBottomSheet: ({
      children,
      visible,
      ...props
    }: NativeBottomSheetProps) =>
      visible
        ? ReactRuntime.createElement(ReactNative.View, props, children)
        : null,
  };
});

jest.mock("../../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: jest.fn(),
}));

import { AudiobookAddSheet } from "./AudiobookAddSheet";

const feedPreview = {
  preview_revision: "revision-1",
  preview_token: "preview-token",
  title: "The RSS Book",
  author: "A. Narrator",
  publisher: "Audio House",
  description: null,
  language: "en",
  cover_url: "/api/content/audiobook/feeds/preview-cover?cap=one",
  chapter_count: 2,
  unsupported_entry_count: 0,
  known_duration_seconds: 120,
  duration_complete: true,
  ordering_basis: "document" as const,
  ordering_ambiguous: false,
  chapters: [
    {
      preview_id: "chapter-1",
      display_order: 0,
      title: "Chapter One",
      duration_seconds: 60,
      file_size_bytes: null,
      mime_type: "audio/mpeg",
    },
    {
      preview_id: "chapter-2",
      display_order: 1,
      title: "Chapter Two",
      duration_seconds: 60,
      file_size_bytes: null,
      mime_type: "audio/mpeg",
    },
  ],
  chapters_truncated: false,
};

describe("AudiobookAddSheet", () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockPreviewFeed.mockResolvedValue(feedPreview);
    mockSubscribeFeed.mockResolvedValue({
      status: "subscribed",
      feed_id: 42,
      book: { id: "rss-book" },
    });
  });

  it("opens file and RSS choices in a compact sheet over the Library", () => {
    const onAddFile = jest.fn();
    const onClose = jest.fn();
    render(
      <AudiobookAddSheet
        visible
        onAddFile={onAddFile}
        onClose={onClose}
        onSubscribed={() => undefined}
      />,
    );

    const sheet = screen.getByTestId("audiobook-add-sheet");
    expect(sheet.props.showDragIndicator).toBe(true);
    expect(sheet.props.snapPoints).toHaveLength(1);
    expect(typeof sheet.props.snapPoints[0]).toBe("number");
    expect(sheet.props.snapPoints[0]).toBeLessThanOrEqual(
      Dimensions.get("window").height * 0.65,
    );
    expect(sheet.props.dismissible).toBe(true);
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Add RSS audiobook" }),
    ).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Add file" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onAddFile).toHaveBeenCalledTimes(1);
  });

  it("expands the same sheet for RSS and returns to compact choices on Back", () => {
    render(
      <AudiobookAddSheet
        visible
        onAddFile={() => undefined}
        onClose={() => undefined}
        onSubscribed={() => undefined}
      />,
    );

    const sheet = screen.getByTestId("audiobook-add-sheet");
    const chooserSnapPoints = sheet.props.snapPoints;
    fireEvent.press(screen.getByRole("button", { name: "Add RSS audiobook" }));
    expect(sheet.props.snapPoints).toEqual(["85%"]);
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(
      screen.getByRole("header", {
        name: "Subscribe to an audiobook feed",
      }),
    ).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("header", { name: "Add audiobook" })).toBeTruthy();
    expect(screen.getByTestId("audiobook-add-sheet")).toBe(sheet);
    expect(sheet.props.snapPoints).toEqual(chooserSnapPoints);
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
  });

  it("offers Cancel outside the scrollable choices without starting any import", () => {
    const onClose = jest.fn();
    const onAddFile = jest.fn();
    render(
      <AudiobookAddSheet
        visible
        onAddFile={onAddFile}
        onClose={onClose}
        onSubscribed={jest.fn()}
      />,
    );
    expect(
      within(screen.getByTestId("audiobook-add-methods")).queryByRole(
        "button",
        { name: "Cancel" },
      ),
    ).toBeNull();
    fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onAddFile).not.toHaveBeenCalled();
    expect(mockPreviewFeed).not.toHaveBeenCalled();
    expect(mockSubscribeFeed).not.toHaveBeenCalled();
  });

  it("bounds the chooser on short screens and large text without hiding Cancel", () => {
    const originalWindow = Dimensions.get("window");
    const { unmount } = render(
      <AudiobookAddSheet
        visible
        onAddFile={jest.fn()}
        onClose={jest.fn()}
        onSubscribed={jest.fn()}
      />,
    );
    try {
      act(() =>
        Dimensions.set({
          window: { ...originalWindow, height: 320, fontScale: 2 },
        }),
      );
      const sheet = screen.getByTestId("audiobook-add-sheet");
      expect(sheet.props.snapPoints[0]).toBeLessThanOrEqual(320 * 0.65);
      expect(screen.getByTestId("audiobook-add-methods")).toHaveStyle({
        flex: 1,
        minHeight: 0,
      });
      expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
      expect(screen.getByRole("button", { name: "Add file" })).toBeTruthy();
    } finally {
      unmount();
      act(() => Dimensions.set({ window: originalWindow }));
    }
  });

  it("keeps RSS and Cancel available when file import is unsupported", () => {
    render(
      <AudiobookAddSheet
        visible
        onClose={jest.fn()}
        onSubscribed={jest.fn()}
      />,
    );
    expect(
      screen.getByRole("button", { name: "Add RSS audiobook" }),
    ).toBeTruthy();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add file" })).toBeNull();
  });

  it("blocks dismissal and Back while a feed preview is pending", async () => {
    let finishPreview!: (value: typeof feedPreview) => void;
    mockPreviewFeed.mockReturnValueOnce(
      new Promise((resolve) => {
        finishPreview = resolve;
      }),
    );
    const onClose = jest.fn();
    render(
      <AudiobookAddSheet visible onClose={onClose} onSubscribed={jest.fn()} />,
    );
    fireEvent.press(screen.getByRole("button", { name: "Add RSS audiobook" }));
    fireEvent.changeText(
      screen.getByLabelText("RSS feed URL"),
      "https://example.com/book.xml",
    );
    fireEvent.press(screen.getByRole("button", { name: "Preview feed" }));
    const sheet = screen.getByTestId("audiobook-add-sheet");
    expect(sheet.props.dismissible).toBe(false);
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
    fireEvent(sheet, "dismiss");
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => finishPreview(feedPreview));
    expect(sheet.props.dismissible).toBe(true);
  });

  it("previews and subscribes without auto-opening the returned book", async () => {
    const onClose = jest.fn();
    const onSubscribed = jest.fn();
    render(
      <AudiobookAddSheet
        visible
        onAddFile={() => undefined}
        onClose={onClose}
        onSubscribed={onSubscribed}
      />,
    );

    fireEvent.press(screen.getByRole("button", { name: "Add RSS audiobook" }));
    fireEvent.changeText(
      screen.getByLabelText("RSS feed URL"),
      "https://example.com/book.xml",
    );
    fireEvent.press(screen.getByRole("button", { name: "Preview feed" }));

    expect(await screen.findByText("The RSS Book")).toBeTruthy();
    expect(screen.getByText("2 chapters")).toBeTruthy();
    expect(screen.getByText("Chapter One")).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Subscribe" }));

    await waitFor(() => {
      expect(mockPreviewFeed).toHaveBeenCalledWith(
        "https://example.com/book.xml",
      );
      expect(mockSubscribeFeed).toHaveBeenCalledWith(
        "https://example.com/book.xml",
        feedPreview,
      );
      expect(onClose).toHaveBeenCalledTimes(1);
      expect(onSubscribed).toHaveBeenCalledWith();
    });
  });

  it("shows safe feed-specific copy instead of a raw request failure", async () => {
    mockPreviewFeed.mockRejectedValueOnce(
      new Error("GET https://private.test?token=secret returned 500"),
    );
    render(
      <AudiobookAddSheet
        visible
        onClose={() => undefined}
        onSubscribed={() => undefined}
      />,
    );

    fireEvent.press(screen.getByRole("button", { name: "Add RSS audiobook" }));
    fireEvent.changeText(
      screen.getByLabelText("RSS feed URL"),
      "https://example.com/book.xml",
    );
    fireEvent.press(screen.getByRole("button", { name: "Preview feed" }));

    expect(
      await screen.findByText(
        "We couldn't preview this feed. Check the URL and try again.",
      ),
    ).toBeTruthy();
    expect(screen.queryByText(/private\.test|token=secret/)).toBeNull();
  });
});
