import React from "react";
import {
  act,
  cleanupAsync,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  playerCoreResource,
} from "@lumoralingo/shared/client-cache";
import AudiobookPlayerScreen from "../../../app/audiobook/[bookId]";

const fixture = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  request: vi.fn(),
  getMediaAccess: vi.fn(),
  getProgress: vi.fn(),
  putProgress: vi.fn(),
  transcribe: vi.fn(),
  createPlayer: vi.fn(),
  seek: vi.fn(),
  remove: vi.fn(),
  pause: vi.fn(),
  play: vi.fn(),
  onStatus: null as null | ((status: object) => void),
  collocations: vi.fn(() => []),
  load: vi.fn(),
  prefetch: vi.fn(),
  startAt: undefined as string | undefined,
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => fixture.cache,
}));
vi.mock("../../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://a.test",
}));
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  authFetch: fixture.request,
  audiobookApi: {
    getMediaAccess: fixture.getMediaAccess,
    getProgress: fixture.getProgress,
    putProgress: fixture.putProgress,
    transcribe: fixture.transcribe,
  },
}));
vi.mock("@lumoralingo/shared", async (original) => ({
  ...(await original<typeof import("@lumoralingo/shared")>()),
  useCollocationLoader: () => ({
    getCollocations: fixture.collocations,
    loadCollocations: fixture.load,
    prefetchCollocations: fixture.prefetch,
  }),
}));
vi.mock("@lumoralingo/store", () => ({
  useSettingsStore: (selector: (state: object) => unknown) =>
    selector({ collocationDisplayLevel: "basic" }),
}));
vi.mock("../../lib/activeWordbookSnapshot", () => {
  const empty = new Set();
  const state = {
    masteredWordSet: empty,
    masteredPhraseSet: empty,
    wordbookWordSet: empty,
    wordbookPhraseSet: empty,
    studyWordSet: empty,
    studyPhraseSet: empty,
  };
  return { useEffectiveHighlightSets: () => state };
});
vi.mock("expo-router", () => ({
  useLocalSearchParams: () => ({ bookId: "book", startAt: fixture.startAt }),
  useRouter: () => ({ back: vi.fn() }),
  Stack: { Screen: () => null },
}));
vi.mock("expo-audio", () => ({ createAudioPlayer: fixture.createPlayer }));
vi.mock("lucide-react-native", () => ({ ChevronLeft: () => null }));
vi.mock("../../hooks/useWordExplainer", () => ({
  useWordExplainer: () => ({ selectedWord: null }),
}));
vi.mock("../../currentActivity/useFocusedActivitySource", () => ({
  useFocusedActivitySource: () => {},
}));
vi.mock("../../utils/analyticsTracker", () => ({
  trackEvent: vi.fn(),
  trackScreenView: vi.fn(),
}));
vi.mock("../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: vi.fn(),
  getMobileActionFailureFeedback: () => ({
    titleDescriptor: { key: "content:audiobook.readerUnavailable" },
    messageDescriptor: { key: "content:audiobook.openFailed" },
  }),
}));
vi.mock("../../components/DictionaryModal", () => ({
  DictionaryModal: () => null,
}));
vi.mock("../../components/ui/nativeNotice", () => ({
  showNativeNotice: vi.fn(),
}));
vi.mock("../../components/ui/nativeDialog", () => ({
  showNativeAlert: vi.fn(),
}));
vi.mock("../reading/native/NativeSentence", async () => {
  const { Text } = await import("react-native");
  return {
    NativeSentence: ({ text }: { text: string }) => <Text>{text}</Text>,
  };
});
vi.mock("./AudiobookPlaybackControls", () => ({
  AudiobookPlaybackControls: () => null,
}));

const oldRevision = "a".repeat(64),
  newRevision = "b".repeat(64);
const bundle = (
  revision = oldRevision,
  text = "Saved audiobook subtitles",
) => ({
  id: "audiobook:book:0",
  source_type: "audiobook",
  title: "Saved book",
  audio_url: "/api/content/audiobook/book/audio?track=0",
  metadata: { subtitle_revision: revision, track_count: 1 },
  blocks: [{ type: "audio_segment", text, start_time: 0, end_time: 10 }],
});
let client: QueryClient;
function mount() {
  return render(
    <QueryClientProvider client={client}>
      <AudiobookPlayerScreen />
    </QueryClientProvider>,
  );
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  return {
    promise: new Promise<T>((done) => {
      resolve = done;
    }),
    resolve: (value: T) => resolve(value),
  };
}
beforeEach(async () => {
  vi.resetAllMocks();
  fixture.cache = new ClientReadCache(createMemoryCacheStorage());
  fixture.cache.setScope("account-a");
  fixture.startAt = undefined;
  fixture.request.mockResolvedValue(Response.json(bundle()));
  fixture.getMediaAccess.mockResolvedValue({
    audio_url:
      "/api/content/audiobook/book/audio?track=0&playback_token=signed",
    expires_in: 43_200,
  });
  fixture.getProgress.mockResolvedValue({
    track_index: 0,
    position_seconds: 32,
  });
  fixture.putProgress.mockResolvedValue({});
  fixture.seek.mockResolvedValue(undefined);
  fixture.createPlayer.mockImplementation(() => ({
    seekTo: fixture.seek,
    pause: fixture.pause,
    remove: fixture.remove,
    play: fixture.play,
    addListener: (_: string, callback: (status: object) => void) => {
      fixture.onStatus = callback;
      return { remove: vi.fn() };
    },
  }));
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: 0 } },
  });
  await fixture.cache.read(
    playerCoreResource(fixture.request, {
      sourceType: "audiobook",
      contentId: "book",
      locale: "en-US",
    }),
  );
  fixture.request.mockImplementation(async () =>
    Response.json({ subtitle_revision: oldRevision, job: null }),
  );
});
afterEach(async () => {
  await cleanupAsync();
  client.clear();
  fixture.cache.dispose();
  fixture.onStatus = null;
});

describe("native audiobook cached screen and playback ownership", () => {
  it("keeps old subtitles and offers a direct retry when the background job failed", async () => {
    fixture.request.mockResolvedValue(
      Response.json({
        subtitle_revision: oldRevision,
        job: { id: "job", status: "failed" },
      }),
    );
    fixture.transcribe.mockResolvedValue({ status: "pending" });
    mount();
    await waitFor(() =>
      expect(
        screen.getByText("We couldn't generate subtitles. Try again."),
      ).toBeTruthy(),
    );
    expect(screen.getByText("Saved audiobook subtitles")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Try again"));
    await waitFor(() =>
      expect(fixture.transcribe).toHaveBeenCalledWith("book", 0, true),
    );
    expect(screen.getByText("Saved audiobook subtitles")).toBeTruthy();
  });
  it("loads playback from live signed media access rather than the cached core URL", async () => {
    mount();

    await waitFor(() => expect(fixture.createPlayer).toHaveBeenCalled());
    expect(fixture.getMediaAccess).toHaveBeenCalledWith("book", 0, {
      signal: expect.any(AbortSignal),
    });
    expect(fixture.createPlayer).toHaveBeenCalledWith(
      {
        uri: "https://a.test/api/content/audiobook/book/audio?track=0&playback_token=signed",
      },
      { updateInterval: 250 },
    );
  });

  it("shows restored subtitles before live progress, and leaving early never writes zero", async () => {
    fixture.getProgress.mockReturnValue(new Promise(() => {}));
    const view = mount();
    await waitFor(() =>
      expect(screen.getByText("Saved audiobook subtitles")).toBeTruthy(),
    );
    expect(fixture.createPlayer).not.toHaveBeenCalled();
    await view.unmountAsync();
    expect(fixture.putProgress).not.toHaveBeenCalled();
    expect(fixture.getProgress.mock.calls[0][1].signal.aborted).toBe(true);
  });
  it("retains subtitles during a version refresh and does not recreate or reseek playing audio", async () => {
    const pending = deferred<Response>();
    fixture.request.mockImplementation((path: string) =>
      path.includes("/transcription?")
        ? Promise.resolve(
            Response.json({
              subtitle_revision: newRevision,
              job: { id: "job", status: "completed" },
            }),
          )
        : pending.promise,
    );
    const view = mount();
    await waitFor(() => expect(fixture.seek).toHaveBeenCalledWith(32));
    expect(screen.getByText("Saved audiobook subtitles")).toBeTruthy();
    await act(async () =>
      fixture.onStatus?.({
        isLoaded: true,
        currentTime: 42,
        duration: 100,
        playing: true,
        isBuffering: false,
      }),
    );
    await act(async () =>
      pending.resolve(
        Response.json(bundle(newRevision, "Updated audiobook subtitles")),
      ),
    );
    await waitFor(() =>
      expect(screen.getByText("Updated audiobook subtitles")).toBeTruthy(),
    );
    expect(fixture.createPlayer).toHaveBeenCalledTimes(1);
    expect(fixture.seek).toHaveBeenCalledTimes(1);
    expect(fixture.remove).not.toHaveBeenCalled();
    await view.unmountAsync();
    await waitFor(() =>
      expect(fixture.putProgress).toHaveBeenCalledWith(
        "book",
        expect.objectContaining({ position_seconds: 42 }),
      ),
    );
  });
  it("does not overwrite progress when audio has not loaded", async () => {
    const view = mount();
    await waitFor(() => expect(fixture.seek).toHaveBeenCalledWith(32));
    await view.unmountAsync();
    expect(fixture.putProgress).not.toHaveBeenCalled();
  });
  it("does not write the old account's playback into the newly active account", async () => {
    const view = mount();
    await waitFor(() => expect(fixture.seek).toHaveBeenCalledWith(32));
    await act(async () =>
      fixture.onStatus?.({
        isLoaded: true,
        currentTime: 42,
        duration: 100,
        playing: false,
      }),
    );
    fixture.request.mockReturnValue(new Promise(() => {}));
    fixture.getProgress.mockReturnValue(new Promise(() => {}));
    await act(async () => fixture.cache.setScope("account-b"));
    expect(screen.queryByText("Saved audiobook subtitles")).toBeNull();
    expect(fixture.remove).toHaveBeenCalledTimes(1);
    await view.unmountAsync();
    expect(fixture.putProgress).not.toHaveBeenCalled();
  });
});
