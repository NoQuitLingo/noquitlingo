import React from "react";
import {
  act,
  fireEvent,
  render,
  screen,
  userEvent,
  waitFor,
} from "@testing-library/react-native";
import {
  ApiError,
  authService,
  readClientCapabilities,
  type ClientCapabilities,
} from "@noquitlingo/api";
import { bindClientPolicyAdmission } from "@noquitlingo/shared/client-policy";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import type { ComicCatalogItemWithProgress } from "./comicApi";

let mockCache: ClientReadCache;
let unbindCapabilities: () => void;
const mockCapabilities = jest.mocked(readClientCapabilities);
const ocrCapabilities = (
  ocr: ClientCapabilities["features"]["ocr"],
): ClientCapabilities => ({
  schema_version: 1,
  backend_version: null,
  features: { ocr },
});
let mockItems: ComicCatalogItemWithProgress[] = [];
const mockRemove = jest.fn();
const mockPush = jest.fn();
const mockStartOcr = jest.fn();
const mockGetOcrJob = jest.fn();
const mockRefresh = jest.fn();
const mockSuccess = jest.fn();
const mockReport = jest.fn();
const mockSyncToken = jest.fn();

jest.mock("../../components/ui/ConfirmationSheet", () =>
  jest.requireActual("../../components/ui/ConfirmationSheet.tsx"),
);

jest.mock("@noquitlingo/api", () => ({
  ...jest.requireActual("@noquitlingo/api"),
  readClientCapabilities: jest.fn(),
  libraryEntriesApi: { remove: (...args: unknown[]) => mockRemove(...args) },
}));
jest.mock("@noquitlingo/shared", () => ({
  ...jest.requireActual("@noquitlingo/shared"),
  useComicLibraryReadModel: () => ({
    data: {
      items: mockItems,
      hasContent: true,
      hasState: true,
      isLoading: false,
      failure: null,
    },
    actions: { refresh: mockRefresh },
  }),
  useLibraryCollectionsReadModel: () => ({
    data: { source: null, hasDirectory: true },
    actions: { refresh: mockRefresh },
  }),
}));
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: mockPush }),
  useFocusEffect: () => undefined,
}));
jest.mock(
  "react-native-safe-area-context",
  () => require("react-native-safe-area-context/jest/mock").default,
);
jest.mock("lucide-react-native", () => ({
  AlertTriangle: () => null,
  Images: () => null,
  MoreHorizontal: () => null,
  ScanText: () => null,
  Trash2: () => null,
  RefreshCw: () => null,
  Search: () => null,
  Plus: () => null,
  X: () => null,
}));
// Exercise the card actions without requiring native recycler measurement.
jest.mock("@legendapp/list/react-native", () => ({
  LegendList: require("react-native").FlatList,
}));
jest.mock("../../components/CachedCoverImage", () => ({
  CachedCoverImage: () => null,
}));
jest.mock("../../components/library/LibraryCollectionFilter", () => ({
  LibraryCollectionFilter: () => null,
}));
jest.mock("../sources/screens/LibraryCollectionOrganizer", () => ({
  LibraryCollectionOrganizer: () => null,
}));
jest.mock("../content-upload/MobileContentUploadProvider", () => ({
  useMobileContentUploadActions: () => ({ chooseFiles: jest.fn() }),
}));
jest.mock("./comicApi", () => ({
  getComicOcrItemJob: (...args: unknown[]) => mockGetOcrJob(...args),
  startComicOcrItemJob: (...args: unknown[]) => mockStartOcr(...args),
  subscribeComicOcrItemJobs: () => () => {},
}));
jest.mock("./useComicImageAuthToken", () => ({
  useComicImageAuthToken: () => ({
    accessToken: null,
    syncAccessToken: mockSyncToken,
  }),
}));
jest.mock("../../utils/analyticsTracker", () => ({
  trackEvent: jest.fn(),
  trackScreenView: jest.fn(),
}));
jest.mock("../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: (...args: unknown[]) => mockReport(...args),
  getMobileActionFailureFeedback: () => ({
    messageDescriptor: { key: "content:comic.ocrFailed" },
  }),
}));
jest.mock("../../components/ui/nativeNotice", () => ({
  showNativeNotice: (...args: unknown[]) => mockSuccess(...args),
  showRefreshNotice: jest.fn(),
}));

import ComicLibraryScreen from "./ComicLibraryScreen";

const comic = (
  overrides: Partial<ComicCatalogItemWithProgress> = {},
): ComicCatalogItemWithProgress => ({
  id: "comic/exact:id",
  filename: "not-the-item-id.cbz",
  title: "Comic One",
  page_count: 8,
  ...overrides,
});
beforeEach(() => {
  jest.clearAllMocks();
  mockRemove.mockReset();
  mockRemove.mockResolvedValue({});
  mockCache = new ClientReadCache(createMemoryCacheStorage());
  mockCache.setScope("account-a");
  authService.setSessionScope("account-a");
  mockCapabilities.mockResolvedValue(
    ocrCapabilities({ state: "available", comic_item_jobs: true }),
  );
  unbindCapabilities = bindClientPolicyAdmission(mockCache);
  mockGetOcrJob.mockResolvedValue({ job: null });
  mockStartOcr.mockResolvedValue({ status: "queued" });
  mockItems = [comic()];
});
afterEach(() => {
  unbindCapabilities();
  authService.setSessionScope(null);
  mockCache.dispose();
});

it("cancels, confirms the exact comic ID without opening, and retries safe inline failure", async () => {
  let reject!: (error: Error) => void;
  mockRemove.mockImplementationOnce(
    () =>
      new Promise((_done, fail) => {
        reject = fail;
      }),
  );
  const user = userEvent.setup();
  render(<ComicLibraryScreen embeddedInLibraryPager />);
  await user.press(
    screen.getByRole("button", { name: "More options for Comic One" }),
  );
  await user.press(screen.getByRole("button", { name: /Remove Comic One/ }));
  await user.press(screen.getByRole("button", { name: "Cancel" }));
  expect(mockRemove).not.toHaveBeenCalled();
  await user.press(
    screen.getByRole("button", { name: "More options for Comic One" }),
  );
  await user.press(screen.getByRole("button", { name: /Remove Comic One/ }));
  await user.press(screen.getByRole("button", { name: "Remove" }));
  expect(mockRemove).toHaveBeenCalledWith("comic", "comic/exact:id", {
    signal: expect.any(AbortSignal),
  });
  expect(screen.getByRole("button", { name: /^Removing/ })).toBeDisabled();
  fireEvent(screen.getByTestId("library-entry-removal-modal"), "requestClose");
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();
  await act(async () => reject(new Error("/private/comic token=secret")));
  expect(screen.getByRole("alert")).toHaveTextContent(
    /couldn.t confirm removal/i,
  );
  expect(screen.queryByText(/private|secret/)).toBeNull();
  await user.press(screen.getByRole("button", { name: "Remove" }));
  await waitFor(() =>
    expect(screen.queryByTestId("library-entry-removal-modal")).toBeNull(),
  );
  expect(mockRemove).toHaveBeenCalledTimes(2);
  expect(mockSuccess).toHaveBeenCalledTimes(1);
  expect(mockRefresh).not.toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
  expect(mockStartOcr).not.toHaveBeenCalled();
});

it("offers removal on unreadable comics, but never uses filename or list position as an ID", async () => {
  mockItems = [
    comic({ page_count: 0 }),
    comic({ id: "", title: "No identity" }),
  ];
  const user = userEvent.setup();
  render(<ComicLibraryScreen embeddedInLibraryPager />);
  await user.press(
    await screen.findByRole("button", { name: "More options for No identity" }),
  );
  expect(
    screen.queryByRole("button", { name: /Remove No identity/ }),
  ).toBeNull();
  await user.press(
    screen.getByRole("button", { name: "More options for Comic One" }),
  );
  expect(screen.queryByLabelText("Start OCR for Comic One")).toBeNull();
  await user.press(screen.getByRole("button", { name: /Remove Comic One/ }));
  await user.press(screen.getByRole("button", { name: "Remove" }));
  expect(mockRemove).toHaveBeenCalledWith("comic", "comic/exact:id", {
    signal: expect.any(AbortSignal),
  });
  expect(mockPush).not.toHaveBeenCalled();
});

it("keeps existing results and reading without offering unsupported scans or empty menus", async () => {
  mockCapabilities.mockResolvedValue(
    ocrCapabilities({ state: "available", comic_item_jobs: false }),
  );
  mockItems = [comic(), comic({ id: "", title: "No identity" })];
  mockGetOcrJob.mockImplementation(async (sourceId) => ({
    job: sourceId === "comic:comic/exact:id:0" ? { status: "completed" } : null,
  }));
  const user = userEvent.setup();
  render(<ComicLibraryScreen embeddedInLibraryPager />);
  expect(await screen.findByText("OCR ready")).toBeVisible();
  expect(screen.queryByLabelText("More options for No identity")).toBeNull();
  await user.press(screen.getByLabelText("More options for Comic One"));
  expect(screen.queryByLabelText("Start OCR for Comic One")).toBeNull();
  expect(
    screen.getByRole("button", { name: /Remove Comic One/ }),
  ).toBeEnabled();
  await user.press(screen.getByLabelText("Comic One"));
  expect(mockPush).toHaveBeenCalledTimes(1);
});

it("withdraws the scan offer on server denial without replaying the job", async () => {
  const user = userEvent.setup();
  mockStartOcr.mockRejectedValueOnce(
    new ApiError(403, "Unavailable", undefined, {
      code: "feature.unavailable",
      params: {},
      retryable: false,
    }),
  );
  render(<ComicLibraryScreen embeddedInLibraryPager />);
  await user.press(screen.getByLabelText("More options for Comic One"));
  const scan = await screen.findByLabelText("Start OCR for Comic One");
  mockCapabilities.mockResolvedValue(
    ocrCapabilities({ state: "locked", comic_item_jobs: true }),
  );
  await user.press(scan);
  await user.press(screen.getByLabelText("More options for Comic One"));
  expect(
    screen.getByRole("button", { name: /Remove Comic One/ }),
  ).toBeEnabled();
  expect(screen.queryByLabelText("Start OCR for Comic One")).toBeNull();
  expect(mockCapabilities).toHaveBeenCalledTimes(2);
  expect(mockStartOcr).toHaveBeenCalledTimes(1);
});

it("retains the separate OCR and reader actions", async () => {
  const user = userEvent.setup();
  render(<ComicLibraryScreen embeddedInLibraryPager />);
  await user.press(
    screen.getByRole("button", { name: "More options for Comic One" }),
  );
  await user.press(screen.getByLabelText("Start OCR for Comic One"));
  expect(mockCapabilities).toHaveBeenCalledTimes(1);
  expect(mockStartOcr).toHaveBeenCalledWith(
    "comic:comic/exact:id:0",
    "Comic One",
  );
  expect(mockPush).not.toHaveBeenCalled();
  await user.press(screen.getByLabelText("Comic One"));
  expect(mockPush).toHaveBeenCalledTimes(1);
  expect(mockRemove).not.toHaveBeenCalled();
});
