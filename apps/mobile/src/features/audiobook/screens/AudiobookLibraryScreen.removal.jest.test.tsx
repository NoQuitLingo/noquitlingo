import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  userEvent,
  waitFor,
} from "@testing-library/react-native";
import type { AudiobookLibraryItem } from "@noquitlingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";

let mockCache: ClientReadCache;
let mockBooks: AudiobookLibraryItem[] = [];
let mockHasContent = true;
let mockFailure: Error | null = null;
let mockLoading = false;
let mockCoverage: "complete" | "partial" = "complete";
let mockRefreshing = false;
let mockDownloadsLoading = false;
const retainedDownloads = [
  {
    parentId: "retained-rss/id",
    parentTitle: "Downloaded RSS",
    chapterCount: 2,
    creator: "Publisher",
    transcript: null,
  },
];
let mockDownloads = retainedDownloads;
const mockRemove = jest.fn();
const mockUnsubscribe = jest.fn();
const mockConfirm = jest.fn();
const mockRefresh = jest.fn();
const mockNotice = jest.fn();
const mockStartListening = jest.fn();
const mockPause = jest.fn();
const mockResume = jest.fn();
const mockPush = jest.fn();

jest.mock("../../../components/ui/ConfirmationSheet", () =>
  jest.requireActual("../../../components/ui/ConfirmationSheet.tsx"),
);

jest.mock("@noquitlingo/api", () => ({
  ...jest.requireActual("@noquitlingo/api"),
  libraryEntriesApi: { remove: (...args: unknown[]) => mockRemove(...args) },
  audiobookApi: {
    unsubscribeFeed: (...args: unknown[]) => mockUnsubscribe(...args),
  },
}));
jest.mock("@noquitlingo/shared", () => ({
  ...jest.requireActual("@noquitlingo/shared"),
  useAudiobookLibraryReadModel: () => ({
    data: {
      books: mockBooks,
      hasContent: mockHasContent,
      isLoading: mockLoading,
      coverage: mockCoverage,
      isRefreshing: mockRefreshing,
      failure: mockFailure,
    },
    actions: { refresh: mockRefresh },
  }),
  useLibraryCollectionsReadModel: () => ({
    data: { source: null, hasDirectory: true },
    actions: { refresh: mockRefresh },
  }),
}));
jest.mock("@noquitlingo/store", () => ({
  ...jest.requireActual("@noquitlingo/store"),
  useCurrentUser: () => ({ id: "account-a" }),
}));
jest.mock("@tanstack/react-query", () => ({
  ...jest.requireActual("@tanstack/react-query"),
  useQuery: () => ({ data: mockDownloads, isLoading: mockDownloadsLoading }),
}));
jest.mock("../audiobookOfflineQueries", () => ({
  audiobookDownloadsQueryOptions: () => ({}),
}));
jest.mock("../../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);
jest.mock("lucide-react-native", () => ({
  BookOpen: () => null,
  Headphones: () => null,
  FileText: () => null,
  Images: () => null,
  MoreHorizontal: () => null,
  Pause: () => null,
  Play: () => null,
  Plus: () => null,
  Trash2: () => null,
  Search: () => null,
  RefreshCw: () => null,
  X: () => null,
}));
jest.mock("../../../components/CachedCoverImage", () => ({
  CachedCoverImage: () => null,
}));
jest.mock("../../../components/library/LibraryCollectionFilter", () => ({
  LibraryCollectionFilter: () => null,
}));
jest.mock("../../sources/screens/LibraryCollectionOrganizer", () => ({
  LibraryCollectionOrganizer: () => null,
}));
jest.mock("../../content-upload/MobileContentUploadProvider", () => ({
  useMobileContentUploadActions: () => ({ chooseFiles: jest.fn() }),
}));
jest.mock("./AudiobookAddSheet", () => ({ AudiobookAddSheet: () => null }));
jest.mock("../../../services/AudiobookDownloadService", () => ({
  subscribeMobileAudiobookDownloads: () => () => undefined,
}));
jest.mock("../../../services/AudiobookPlaybackService", () => ({
  audiobookPlaybackService: {
    pause: (...args: unknown[]) => mockPause(...args),
    resume: (...args: unknown[]) => mockResume(...args),
  },
}));
jest.mock("../startAudiobookListening", () => ({
  startAudiobookListening: (...args: unknown[]) => mockStartListening(...args),
}));
jest.mock("../useAudiobookPlayback", () => ({
  useAudiobookPlayback: () => ({
    activeBookId: null,
    isAudioPlaying: false,
    isAudioBuffering: false,
    playbackRate: 1,
  }),
}));
jest.mock("../../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: jest.fn(),
}));
jest.mock("../../../components/ui/nativeDialog", () => ({
  confirmNativeDialog: (...args: unknown[]) => mockConfirm(...args),
}));
jest.mock("../../../components/ui/nativeNotice", () => ({
  showNativeNotice: (...args: unknown[]) => mockNotice(...args),
  showRefreshNotice: jest.fn(),
}));

import AudiobookLibraryScreen from "./AudiobookLibraryScreen";

const localBook = (kind: "managed" | "operator"): AudiobookLibraryItem => ({
  id: `${kind}/exact:id`,
  title: `${kind} Book`,
  source_kind: kind,
  track_count: 1,
});
const rss: AudiobookLibraryItem = {
  id: "rss/id",
  title: "Subscribed RSS",
  source_kind: "rss",
  subscribed: true,
  feed_id: 17,
  track_count: 2,
};
beforeEach(() => {
  jest.clearAllMocks();
  mockRemove.mockReset();
  mockRemove.mockResolvedValue({});
  mockConfirm.mockResolvedValue(true);
  mockUnsubscribe.mockResolvedValue({});
  mockRefresh.mockResolvedValue(undefined);
  mockCache = new ClientReadCache(createMemoryCacheStorage());
  mockCache.setScope("account-a");
  mockBooks = [localBook("managed"), localBook("operator"), rss];
  mockHasContent = true;
  mockFailure = null;
  mockLoading = false;
  mockCoverage = "complete";
  mockRefreshing = false;
  mockDownloadsLoading = false;
  mockDownloads = retainedDownloads;
});
afterEach(() => mockCache.dispose());

it("keeps a zero-match filter pending while later catalog pages load, then permits genuine empty results", () => {
  mockCoverage = "partial";
  mockRefreshing = true;
  mockDownloads = [];
  const view = render(<AudiobookLibraryScreen embeddedInLibraryPager />);
  fireEvent.changeText(
    screen.getByLabelText("Search audiobooks"),
    "later title",
  );
  expect(screen.getAllByTestId("mobile-library-skeleton-row")).toHaveLength(2);
  expect(screen.queryByText("No matching audiobooks")).toBeNull();
  expect(screen.getByLabelText("Search audiobooks")).toBeTruthy();

  mockRefreshing = false;
  mockFailure = new Error("unavailable");
  view.rerender(<AudiobookLibraryScreen embeddedInLibraryPager />);
  expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  expect(screen.queryByText("No matching audiobooks")).toBeNull();

  mockCoverage = "complete";
  mockFailure = null;
  view.rerender(<AudiobookLibraryScreen embeddedInLibraryPager />);
  expect(screen.queryAllByTestId("mobile-library-skeleton-row")).toHaveLength(
    0,
  );
  expect(screen.getByText("No matching audiobooks")).toBeTruthy();
});

it.each(["server", "downloads"])(
  "does not show the empty onboarding shelf while %s is still unknown",
  async (pending) => {
    mockBooks = [];
    mockDownloads = [];
    mockHasContent = pending !== "server";
    mockLoading = pending === "server";
    mockDownloadsLoading = pending === "downloads";
    const view = render(<AudiobookLibraryScreen embeddedInLibraryPager />);
    expect(screen.getByRole("progressbar", { name: /^Loading/ })).toBeVisible();
    expect(screen.queryByText("No audiobooks yet")).toBeNull();
    mockBooks = [localBook("managed")];
    mockHasContent = true;
    mockLoading = false;
    mockDownloadsLoading = false;
    view.rerender(<AudiobookLibraryScreen embeddedInLibraryPager />);
    expect(
      screen.getByRole("button", { name: "Open audiobook managed Book" }),
    ).toBeVisible();
    expect(screen.queryByRole("progressbar", { name: /^Loading/ })).toBeNull();
  },
);

it.each([true, false])(
  "distinguishes an admitted empty shelf from unavailable data after account switching (retained: %s)",
  async (retained) => {
    mockDownloads = [];
    const view = render(<AudiobookLibraryScreen embeddedInLibraryPager />);
    expect(
      screen.getByRole("button", { name: "Open audiobook managed Book" }),
    ).toBeVisible();

    mockBooks = [];
    mockHasContent = retained;
    mockFailure = new Error("Temporary refresh failure");
    await act(async () => mockCache.setScope("account-b"));
    view.rerender(<AudiobookLibraryScreen embeddedInLibraryPager />);

    expect(
      screen.queryByRole("button", { name: "Open audiobook managed Book" }),
    ).toBeNull();
    if (retained) {
      expect(screen.getByText("No audiobooks yet")).toBeVisible();
      expect(screen.getByRole("button", { name: "Refresh" })).toBeVisible();
      expect(screen.queryByText("Audiobooks unavailable")).toBeNull();
    } else {
      expect(screen.getByText("Audiobooks unavailable")).toBeVisible();
      expect(screen.getByRole("button", { name: "Try again" })).toBeVisible();
      expect(screen.queryByText("No audiobooks yet")).toBeNull();
    }
  },
);

it("keeps retained downloads usable without waiting for the server shelf", () => {
  mockBooks = [];
  mockHasContent = false;
  mockLoading = true;
  render(<AudiobookLibraryScreen embeddedInLibraryPager />);
  expect(
    screen.getByRole("button", { name: "Open audiobook Downloaded RSS" }),
  ).toBeVisible();
  expect(screen.queryByRole("progressbar", { name: /^Loading/ })).toBeNull();
});

it.each(["managed", "operator"] as const)(
  "removes only the exact server %s ID; cancel and removal do not start playback or refresh",
  async (kind) => {
    const user = userEvent.setup();
    render(<AudiobookLibraryScreen embeddedInLibraryPager />);
    const options = `More options for ${kind} Book`;
    await user.press(screen.getByRole("button", { name: options }));
    await user.press(
      screen.getByRole("button", { name: new RegExp(`Remove ${kind} Book`) }),
    );
    await user.press(screen.getByRole("button", { name: "Cancel" }));
    expect(mockRemove).not.toHaveBeenCalled();
    await user.press(screen.getByRole("button", { name: options }));
    await user.press(
      screen.getByRole("button", { name: new RegExp(`Remove ${kind} Book`) }),
    );
    await user.press(screen.getByRole("button", { name: "Remove" }));
    expect(mockRemove).toHaveBeenCalledWith("audiobook", `${kind}/exact:id`, {
      signal: expect.any(AbortSignal),
    });
    await waitFor(() =>
      expect(screen.queryByTestId("library-entry-removal-modal")).toBeNull(),
    );
    expect(mockRefresh).not.toHaveBeenCalled();
    expect(mockUnsubscribe).not.toHaveBeenCalled();
    expect(mockStartListening).not.toHaveBeenCalled();
    expect(mockPause).not.toHaveBeenCalled();
    expect(mockResume).not.toHaveBeenCalled();
    expect(mockPush).not.toHaveBeenCalled();
    expect(
      screen.getByRole("button", { name: "Open audiobook Downloaded RSS" }),
    ).toBeTruthy();
  },
);

it("blocks pending dismissal and retains safe inline context for direct Remove retry", async () => {
  let reject!: (error: Error) => void;
  mockRemove.mockImplementationOnce(
    () =>
      new Promise((_done, fail) => {
        reject = fail;
      }),
  );
  const user = userEvent.setup();
  render(<AudiobookLibraryScreen embeddedInLibraryPager />);
  await user.press(
    screen.getByRole("button", { name: "More options for managed Book" }),
  );
  await user.press(screen.getByRole("button", { name: /Remove managed Book/ }));
  await user.press(screen.getByRole("button", { name: "Remove" }));
  expect(screen.getByRole("button", { name: /^Removing/ })).toBeDisabled();
  fireEvent(screen.getByTestId("library-entry-removal-modal"), "requestClose");
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await act(async () => reject(new Error("/private/audio?token=secret")));
  expect(screen.getByRole("alert")).toHaveTextContent(
    /couldn.t confirm removal/i,
  );
  expect(screen.queryByText(/private|secret/)).toBeNull();
  expect(mockNotice).not.toHaveBeenCalled();
  await user.press(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() =>
    expect(screen.queryByTestId("library-entry-removal-modal")).toBeNull(),
  );
  expect(mockRemove).toHaveBeenCalledTimes(2);
  expect(mockNotice).toHaveBeenCalledTimes(1);
});

it("keeps RSS unsubscribe separate and never offers removal for retained download-only RSS", async () => {
  const user = userEvent.setup();
  render(<AudiobookLibraryScreen embeddedInLibraryPager />);
  expect(
    screen.queryByRole("button", { name: "More options for Downloaded RSS" }),
  ).toBeNull();
  expect(
    screen.queryByRole("button", { name: /Remove Downloaded RSS/ }),
  ).toBeNull();
  await user.press(
    screen.getByRole("button", { name: "More options for Subscribed RSS" }),
  );
  expect(
    screen.queryByRole("button", { name: /Remove Subscribed RSS/ }),
  ).toBeNull();
  await user.press(
    screen.getByRole("button", { name: "Unsubscribe from Subscribed RSS" }),
  );
  expect(mockConfirm).toHaveBeenCalledTimes(1);
  expect(mockUnsubscribe).toHaveBeenCalledWith(17);
  expect(mockRemove).not.toHaveBeenCalled();
  expect(
    screen.getByRole("button", { name: "Open audiobook Downloaded RSS" }),
  ).toBeTruthy();
  await user.press(
    screen.getByRole("button", { name: "Open audiobook Downloaded RSS" }),
  );
  expect(mockStartListening).toHaveBeenCalledWith(
    expect.objectContaining({ bookId: "retained-rss/id" }),
  );
});
