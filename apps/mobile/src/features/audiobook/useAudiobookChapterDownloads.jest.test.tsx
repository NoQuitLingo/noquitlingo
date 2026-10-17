import { act, renderHook } from "@testing-library/react-native";
import type { AudiobookBook } from "@lumoralingo/api";

import { useAudiobookChapterDownloads } from "./useAudiobookChapterDownloads";

const mockDownload = jest.fn();
const mockHaptic = jest.fn();
const mockRefetch = jest.fn();
const mockTasks: unknown[] = [];
const mockBook = {
  id: "rss-book",
  source_kind: "rss",
  chapters: [
    { track_id: "one", display_order: 0, availability: "available" },
    { track_id: "two", display_order: 1, availability: "available" },
  ],
} as unknown as AudiobookBook;

jest.mock("@lumoralingo/api", () => ({
  authService: { captureRuntimeGuard: () => () => true },
}));
jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: [], isSuccess: true, refetch: mockRefetch }),
}));
jest.mock("@lumoralingo/shared/current-activity", () => ({
  subscribeAudiobookBackgroundTasks: () => () => undefined,
  getAudiobookBackgroundTasks: () => mockTasks,
}));
jest.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => "account",
}));
jest.mock("./audiobookOfflineQueries", () => ({
  audiobookDownloadsQueryOptions: () => ({}),
}));
jest.mock("../../services/AudiobookPlaybackService", () => ({
  audiobookPlaybackService: { getActiveBook: () => mockBook },
}));
jest.mock("../../services/AudiobookDownloadService", () => ({
  audiobookDownloadService: {
    downloadChapter: (...args: unknown[]) => mockDownload(...args),
  },
  subscribeMobileAudiobookDownloads: () => () => undefined,
}));
jest.mock("../../lib/mobileHaptics", () => ({
  playMobileHaptic: (...args: unknown[]) => mockHaptic(...args),
}));
jest.mock("../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: jest.fn(),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockDownload.mockReset().mockResolvedValue(undefined);
});

it("acknowledges a completed Download all once, not per chapter or on mount", async () => {
  const { result } = renderHook(() => useAudiobookChapterDownloads(mockBook));
  expect(mockHaptic).not.toHaveBeenCalled();
  await act(async () => result.current.actions.downloadAll());
  expect(mockHaptic).toHaveBeenCalledTimes(1);
  expect(mockHaptic).toHaveBeenCalledWith("complete", expect.any(Function));
});

it("reports one batch failure rather than success when one chapter fails", async () => {
  mockDownload.mockRejectedValueOnce(new Error("storage unavailable"));
  const { result } = renderHook(() => useAudiobookChapterDownloads(mockBook));
  await act(async () => result.current.actions.downloadAll());
  expect(mockHaptic).toHaveBeenCalledTimes(1);
  expect(mockHaptic).toHaveBeenCalledWith("error", expect.any(Function));
});

it("does not celebrate a canceled batch", async () => {
  mockDownload.mockRejectedValueOnce(
    Object.assign(new Error("cancelled"), { name: "AbortError" }),
  );
  const { result } = renderHook(() => useAudiobookChapterDownloads(mockBook));
  await act(async () => result.current.actions.downloadAll());
  expect(mockHaptic).not.toHaveBeenCalled();
});
