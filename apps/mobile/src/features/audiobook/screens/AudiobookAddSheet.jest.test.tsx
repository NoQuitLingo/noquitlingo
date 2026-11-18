import React from "react";
import {
  Dimensions,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  StyleSheet,
} from "react-native";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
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

jest.mock("../../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: jest.fn(),
}));

import { authService } from "@lumoralingo/api";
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
  afterEach(() => jest.restoreAllMocks());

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
    jest.replaceProperty(Platform, "OS", "android");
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
    expect(StyleSheet.flatten(sheet.props.style).height).toBeLessThanOrEqual(
      Dimensions.get("window").height * 0.65,
    );
    expect(sheet).toHaveStyle({ maxHeight: "85%" });
    expect(
      screen.getByTestId("audiobook-add-backdrop", {
        includeHiddenElements: true,
      }),
    ).not.toBeDisabled();
    expect(screen.getByRole("button", { name: "Cancel" })).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Add RSS audiobook" }),
    ).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Add file" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onAddFile).toHaveBeenCalledTimes(1);
  });

  it("waits for the iOS sheet dismissal before opening the file picker", () => {
    jest.replaceProperty(Platform, "OS", "ios");
    const onAddFile = jest.fn();
    const onClose = jest.fn();
    render(
      <AudiobookAddSheet
        visible
        onAddFile={onAddFile}
        onClose={onClose}
        onSubscribed={jest.fn()}
      />,
    );

    const modal = screen.UNSAFE_getByType(Modal);
    fireEvent.press(screen.getByRole("button", { name: "Add file" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onAddFile).not.toHaveBeenCalled();
    fireEvent.press(screen.getByRole("button", { name: "Add file" }));
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent(modal, "dismiss");
    expect(onAddFile).toHaveBeenCalledTimes(1);
    fireEvent(modal, "dismiss");
    expect(onAddFile).toHaveBeenCalledTimes(1);
  });

  it("does not open a queued iOS picker for a retired account runtime", () => {
    jest.replaceProperty(Platform, "OS", "ios");
    let current = true;
    jest
      .spyOn(authService, "captureRuntimeGuard")
      .mockReturnValue(() => current);
    const onAddFile = jest.fn();
    render(
      <AudiobookAddSheet
        visible
        onAddFile={onAddFile}
        onClose={jest.fn()}
        onSubscribed={jest.fn()}
      />,
    );
    const modal = screen.UNSAFE_getByType(Modal);
    fireEvent.press(screen.getByRole("button", { name: "Add file" }));
    current = false;
    fireEvent(modal, "dismiss");
    expect(onAddFile).not.toHaveBeenCalled();
  });

  it("abandons a queued iOS picker when its sheet owner unmounts", () => {
    jest.replaceProperty(Platform, "OS", "ios");
    const onAddFile = jest.fn();
    const view = render(
      <AudiobookAddSheet
        visible
        onAddFile={onAddFile}
        onClose={jest.fn()}
        onSubscribed={jest.fn()}
      />,
    );
    const didDismiss = screen.UNSAFE_getByType(Modal).props.onDismiss;
    fireEvent.press(screen.getByRole("button", { name: "Add file" }));
    view.unmount();
    act(() => didDismiss?.());
    expect(onAddFile).not.toHaveBeenCalled();
  });

  it("keeps URL entry compact and returns to choices on Back", () => {
    render(
      <AudiobookAddSheet
        visible
        onAddFile={() => undefined}
        onClose={() => undefined}
        onSubscribed={() => undefined}
      />,
    );

    const sheet = screen.getByTestId("audiobook-add-sheet");
    const chooserHeight = StyleSheet.flatten(sheet.props.style).height;
    fireEvent.press(screen.getByRole("button", { name: "Add RSS audiobook" }));
    expect(sheet).toHaveStyle({ height: 344, maxHeight: "85%" });
    expect(screen.getByTestId("audiobook-rss-scroll")).toHaveStyle({
      flex: 1,
      minHeight: 0,
    });
    expect(screen.UNSAFE_getByType(KeyboardAvoidingView).props.behavior).toBe(
      "padding",
    );
    expect(screen.UNSAFE_getByType(Modal).props).toMatchObject({
      navigationBarTranslucent: true,
      statusBarTranslucent: true,
      presentationStyle: "overFullScreen",
    });
    expect(screen.queryByRole("button", { name: "Cancel" })).toBeNull();
    expect(
      screen.getByRole("header", {
        name: "Add RSS audiobook",
      }),
    ).toBeTruthy();
    fireEvent.press(screen.getByRole("button", { name: "Back" }));
    expect(screen.getByRole("header", { name: "Add audiobook" })).toBeTruthy();
    expect(screen.getByTestId("audiobook-add-sheet")).toBe(sheet);
    expect(sheet).toHaveStyle({ height: chooserHeight });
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
      expect(StyleSheet.flatten(sheet.props.style).height).toBeLessThanOrEqual(
        320 * 0.65,
      );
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
    const backdrop = screen.getByTestId("audiobook-add-backdrop", {
      includeHiddenElements: true,
    });
    expect(backdrop).toBeDisabled();
    expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Close" })).toBeDisabled();
    fireEvent.press(backdrop);
    expect(onClose).not.toHaveBeenCalled();
    await act(async () => finishPreview(feedPreview));
    expect(backdrop).not.toBeDisabled();
  });

  it("previews and subscribes without auto-opening the returned book", async () => {
    const dismissKeyboard = jest
      .spyOn(Keyboard, "dismiss")
      .mockImplementation(() => undefined);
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
    expect(screen.queryByText("RSS audiobook")).toBeNull();
    expect(
      screen.queryByText(
        "Preview an RSS audiobook before adding it to your library.",
      ),
    ).toBeNull();
    expect(dismissKeyboard).toHaveBeenCalled();
    expect(
      StyleSheet.flatten(screen.getByTestId("audiobook-add-sheet").props.style)
        .height,
    ).toBe(Math.min(664, Dimensions.get("window").height * 0.8));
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
