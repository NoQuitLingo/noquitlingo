import { act, renderHook } from "@testing-library/react-native";
import type { AudiobookBook } from "@noquitlingo/api";

import { useAudiobookChapterDownloads } from "./useAudiobookChapterDownloads";

const mockDownload = jest.fn();
const mockHaptic = jest.fn();
const mockRefetch = jest.fn();
const mockTasks: unknown[] = [];
const mockBook = {
  id: "rss-book",
  source_kind: "rss",
  chapters: [{ track_id: "one", display_order: 0, availability: "available" }],
} as unknown as AudiobookBook;

jest.mock("@noquitlingo/api", () => ({
  authService: { captureRuntimeGuard: () => () => true },
}));
jest.mock("@tanstack/react-query", () => ({
  useQuery: () => ({ data: [], isSuccess: true, refetch: mockRefetch }),
}));
jest.mock("@noquitlingo/shared/current-activity", () => ({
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

it("acknowledges a chapter download only after completion", async () => {
  const { result } = renderHook(() => useAudiobookChapterDownloads(mockBook));
  expect(mockHaptic).not.toHaveBeenCalled();
  await act(async () => result.current.actions.download(mockBook.chapters[0]));
  expect(mockHaptic).toHaveBeenCalledTimes(1);
  expect(mockHaptic).toHaveBeenCalledWith("complete", expect.any(Function));
});

it("does not report a canceled download as a failure or completion", async () => {
  mockDownload.mockRejectedValueOnce(
    Object.assign(new Error("cancelled"), { name: "AbortError" }),
  );
  const { result } = renderHook(() => useAudiobookChapterDownloads(mockBook));
  await act(async () => result.current.actions.download(mockBook.chapters[0]));
  expect(mockHaptic).not.toHaveBeenCalled();
  expect(result.current.data.failed.size).toBe(0);
});
