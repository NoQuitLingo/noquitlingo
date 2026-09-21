import React from "react";
import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";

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
      testID,
      visible,
    }: {
      children: React.ReactNode;
      testID?: string;
      visible: boolean;
    }) =>
      visible
        ? ReactRuntime.createElement(ReactNative.View, { testID }, children)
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

  it("keeps file and RSS entry in one stable sheet", () => {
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

    expect(screen.getByTestId("audiobook-add-sheet")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Add RSS audiobook" }),
    ).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Add file" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onAddFile).toHaveBeenCalledTimes(1);
  });

  it("keeps Back in the RSS header without changing the sheet", () => {
    render(
      <AudiobookAddSheet
        visible
        onAddFile={() => undefined}
        onClose={() => undefined}
        onSubscribed={() => undefined}
      />,
    );

    const sheet = screen.getByTestId("audiobook-add-sheet");
    fireEvent.press(screen.getByRole("button", { name: "Add RSS audiobook" }));
    expect(
      screen.getByRole("header", {
        name: "Subscribe to an audiobook feed",
      }),
    ).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("header", { name: "Add audiobook" })).toBeTruthy();
    expect(screen.getByTestId("audiobook-add-sheet")).toBe(sheet);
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
