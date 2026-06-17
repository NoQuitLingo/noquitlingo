import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, fireEvent, screen } from "@testing-library/react-native/pure";

import { renderWithProviders } from "../../../test/renderWithProviders";
import { SourcesScreen } from "./SourcesScreen";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const sourcesScreenMocks = vi.hoisted(() => ({
  back: vi.fn(),
  push: vi.fn(),
  getLocalSourceLibrary: vi.fn(),
  listDownloads: vi.fn(),
  openItem: vi.fn(),
  trackEvent: vi.fn(),
  trackScreenView: vi.fn(),
  useNavBackHandler: vi.fn(),
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const { createReactNativeMock } = await import(
    "../../../test/reactNativeTestingMocks"
  );
  const base = createReactNativeMock(React);
  return {
    ...base,
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
});

vi.mock("react-native-safe-area-context", async () => {
  const React = await import("react");
  const { createSafeAreaContextMock } = await import(
    "../../../test/reactNativeTestingMocks"
  );
  return createSafeAreaContextMock(React);
});

vi.mock("expo-image", async () => {
  const React = await import("react");
  return {
    Image: (props: Record<string, unknown>) =>
      React.createElement("ExpoImage", { ...props, testID: "source-cover-image" }),
  };
});

vi.mock("expo-router", () => ({
  useRouter: () => ({
    back: sourcesScreenMocks.back,
    push: sourcesScreenMocks.push,
  }),
}));

vi.mock("../../nav/useNavBackHandler", () => ({
  useNavBackHandler: sourcesScreenMocks.useNavBackHandler,
}));

vi.mock("@lumoralingo/api", () => ({
  authService: {
    getAccessToken: vi.fn().mockResolvedValue(null),
    isTokenExpired: vi.fn().mockResolvedValue(false),
    refreshAccessToken: vi.fn().mockResolvedValue(undefined),
  },
  sourcesApi: {
    getLocalSourceLibrary: sourcesScreenMocks.getLocalSourceLibrary,
    listDownloads: sourcesScreenMocks.listDownloads,
    openItem: sourcesScreenMocks.openItem,
  },
}));

vi.mock("../../../utils/analyticsTracker", () => ({
  trackEvent: sourcesScreenMocks.trackEvent,
  trackScreenView: sourcesScreenMocks.trackScreenView,
}));

vi.mock("../../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => value?.trim() || undefined,
  isProtectedAssetUrl: () => false,
}));

vi.mock("../../../lib/platform-init", () => ({
  getApiBaseUrl: () => "http://127.0.0.1:8000",
}));

vi.mock("lucide-react-native", () => {
  const Icon = (props: Record<string, unknown>) =>
    React.createElement("Icon", props);
  return {
    BookOpen: Icon,
    Check: Icon,
    ChevronDown: Icon,
    ChevronLeft: Icon,
    Headphones: Icon,
    Images: Icon,
    MoreHorizontal: Icon,
    RefreshCw: Icon,
    Target: Icon,
  };
});

const localLibrary = {
  schema_version: "1.0",
  sources: [
    {
      source_db_id: 1,
      source_id: "builtin:reading:local",
      source_type: "reading",
      title: "Reading Library",
      summary: "Local EPUB books",
      cover_url: null,
      items: [
        {
          item_db_id: 101,
          item_id: "book-one",
          title: "Book One",
          item_type: "book",
          cover_url: "https://example.com/book-one.jpg",
          cover: null,
          summary: null,
          mode_capabilities: {
            reading: "native",
            sentence_study: "derivable",
          },
          resources: {},
          published_at: null,
          updated_at: "2026-01-01T00:00:00Z",
        },
      ],
    },
    {
      source_db_id: 2,
      source_id: "builtin:visual-reading:local",
      source_type: "visual-reading",
      title: "Comic Library",
      summary: "Local comics",
      cover_url: null,
      items: [
        {
          item_db_id: 303,
          item_id: "comic-one",
          title: "Comic One",
          item_type: "comic_book",
          cover_url: null,
          cover: null,
          summary: null,
          mode_capabilities: {},
          resources: {},
          published_at: null,
          updated_at: "2026-01-03T00:00:00Z",
        },
      ],
    },
    {
      source_db_id: 3,
      source_id: "builtin:audiobook:local",
      source_type: "audiobook",
      title: "Audiobook Library",
      summary: "Local audiobooks",
      cover_url: null,
      items: [
        {
          item_db_id: 202,
          item_id: "audio-one",
          title: "Audio One",
          item_type: "audiobook",
          cover_url: null,
          cover: null,
          summary: null,
          mode_capabilities: {
            audiobook_casual: "native",
          },
          resources: {},
          published_at: null,
          updated_at: "2026-01-02T00:00:00Z",
        },
      ],
    },
  ],
};

describe("SourcesScreen local library", () => {
  beforeEach(() => {
    sourcesScreenMocks.back.mockReset();
    sourcesScreenMocks.push.mockReset();
    sourcesScreenMocks.getLocalSourceLibrary.mockReset();
    sourcesScreenMocks.getLocalSourceLibrary.mockResolvedValue(localLibrary);
    sourcesScreenMocks.listDownloads.mockReset();
    sourcesScreenMocks.listDownloads.mockResolvedValue({
      schema_version: "1.0",
      items: [],
    });
    sourcesScreenMocks.openItem.mockReset();
    sourcesScreenMocks.openItem.mockResolvedValue({
      path: "/player/audiobook/audio-one",
      query: {},
    });
    sourcesScreenMocks.trackEvent.mockReset();
    sourcesScreenMocks.trackScreenView.mockReset();
    sourcesScreenMocks.useNavBackHandler.mockReset();
  });

  const renderSourcesScreen = async () => {
    renderWithProviders(<SourcesScreen hideBack />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  it("switches active local sources and opens shelf item modes", async () => {
    await renderSourcesScreen();

    expect(await screen.findByText("Reading Library")).toBeTruthy();
    expect(screen.getByText("Book One")).toBeTruthy();

    const booksShelf = screen.getByLabelText("Books shelf, 1 item");
    expect(booksShelf).toBeTruthy();
    expect(booksShelf.props.accessibilityRole).toBe("button");
    expect(screen.getByLabelText("Comics shelf, 1 item")).toBeTruthy();
    expect(screen.getByLabelText("Audio shelf, 1 item")).toBeTruthy();
    expect(screen.queryByText(/ready/i)).toBeNull();

    fireEvent.press(screen.getByLabelText("Comics shelf, 1 item"));
    expect(screen.getAllByText("Comic One").length).toBeGreaterThan(0);
    fireEvent.press(screen.getByLabelText("Open Comic One"));
    expect(sourcesScreenMocks.openItem).not.toHaveBeenCalledWith(303, expect.anything());
    expect(sourcesScreenMocks.push).toHaveBeenCalledWith("/comic/comic-one");
    expect(screen.queryByText("Study Modes")).toBeNull();

    fireEvent.press(screen.getByLabelText("Audio shelf, 1 item"));

    expect(screen.getAllByText("Audio One").length).toBeGreaterThan(0);
    expect(screen.queryByText("Open In")).toBeNull();

    fireEvent.press(screen.getByLabelText("Open Audio One details"));
    expect(screen.getByText("Back to Library")).toBeTruthy();
    expect(screen.getByText("Study Modes")).toBeTruthy();
    fireEvent.press(screen.getByText("Casual"));

    await act(async () => {
      await Promise.resolve();
    });

    expect(sourcesScreenMocks.openItem).toHaveBeenCalledWith(
      202,
      "audiobook_casual",
    );
    expect(sourcesScreenMocks.push).toHaveBeenCalledWith(
      "/player/audiobook/audio-one",
    );
  });

  it("uses hardware back to leave shelf detail before route navigation", async () => {
    await renderSourcesScreen();

    fireEvent.press(screen.getByLabelText("Audio shelf, 1 item"));
    fireEvent.press(screen.getByLabelText("Open Audio One details"));

    const latestBackHandlerCall = sourcesScreenMocks.useNavBackHandler.mock.calls.at(-1)?.[0];
    expect(latestBackHandlerCall).toMatchObject({ enabled: true });

    act(() => {
      latestBackHandlerCall.onBack();
    });

    expect(screen.queryByText("Study Modes")).toBeNull();
    expect(screen.getAllByText("Audio One").length).toBeGreaterThan(0);
    expect(sourcesScreenMocks.back).not.toHaveBeenCalled();
  });
});
