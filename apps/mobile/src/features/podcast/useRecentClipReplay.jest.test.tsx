import { act, cleanup, renderHook } from "@testing-library/react-native";
import type { PreparedRecentPodcastClip } from "@lumoralingo/shared";
import { useRecentClipReplay } from "./useRecentClipReplay";

let mockRate = 1.5;
const mockPlayer = {
  // The installed native AudioPlayer exposes a getter despite its TS type.
  get playbackRate() {
    return mockRate;
  },
  playing: false,
  currentTime: 0,
  duration: 15,
  setPlaybackRate: jest.fn((rate: number) => {
    mockRate = rate;
  }),
  play: jest.fn(),
  pause: jest.fn(),
  remove: jest.fn(),
  seekTo: jest.fn(),
  addListener: jest.fn(() => ({ remove: jest.fn() })),
};
const mockFile = {
  uri: "file:///recent.wav",
  exists: true,
  write: jest.fn(),
  delete: jest.fn(),
};
jest.mock("expo-audio", () => ({ createAudioPlayer: () => mockPlayer }));
jest.mock("expo-file-system", () => ({
  Paths: { cache: "file:///cache" },
  File: class {
    constructor() {
      return mockFile;
    }
  },
}));

const clip: PreparedRecentPodcastClip = {
  episodeId: 1,
  request: {
    capture_id: "native-rate-contract",
    start_seconds: 10,
    end_seconds: 25,
    transcript: "A frozen segment.",
    source_sha256: "a".repeat(64),
  },
  wav: new Uint8Array([1, 2]),
};

afterEach(() => cleanup());

it("starts a normal-speed preview with the native getter-only rate contract", async () => {
  const { result, unmount } = renderHook(() => useRecentClipReplay(clip));
  await act(() => result.current.toggle());
  expect(result.current.failed).toBe(false);
  expect(mockPlayer.play).toHaveBeenCalledTimes(1);
  expect(mockPlayer.playbackRate).toBe(1);
  unmount();
  expect(mockPlayer.remove).toHaveBeenCalledTimes(1);
  expect(mockFile.delete).toHaveBeenCalledTimes(1);
});
