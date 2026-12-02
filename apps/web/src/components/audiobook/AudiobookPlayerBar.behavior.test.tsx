import { StrictMode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AudiobookBook } from "@lumoralingo/api";

const mocks = vi.hoisted(() => ({ playback: vi.fn() }));
vi.mock("../../context/AudiobookPlaybackContext", () => ({
  useAudiobookPlayback: mocks.playback,
}));
vi.mock("../../utils/audiobookDownloads", () => ({
  listAudiobookDownloads: vi.fn().mockResolvedValue([]),
  subscribeAudiobookDownloads: () => () => undefined,
  supportsAudiobookDownloads: () => false,
  getLocalAudiobookProgress: vi.fn().mockResolvedValue(null),
  downloadAudiobookChapter: vi.fn(),
  removeAudiobookBookDownloads: vi.fn(),
  removeAudiobookDownload: vi.fn(),
}));
vi.mock("../ui/Toast", () => ({ useToast: () => ({ addToast: vi.fn() }) }));

import AudiobookPlayerBar from "./AudiobookPlayerBar";
import { PlayerBarSurface } from "../podcast/PlayerBar";
import { webAudioOwnership } from "../../services/WebAudioOwnership";

const clearance = () =>
  document.documentElement.style.getPropertyValue(
    "--app-player-notice-clearance",
  );
const book: AudiobookBook = {
  id: "book",
  title: "Book",
  chapters: [
    {
      track_id: "chapter",
      track_index: 0,
      display_order: 0,
      title: "Chapter",
      duration_seconds: 60,
      file_size_bytes: 100,
      mime_type: "audio/mpeg",
      media_revision: null,
      availability: "available",
      transcript_status: "missing",
    },
  ],
};

function CurrentRoute() {
  const { pathname, search } = useLocation();
  return (
    <output data-testid="route">
      {pathname}
      {search}
    </output>
  );
}

function Surfaces({ podcastVisible = false }) {
  return (
    <StrictMode>
      <MemoryRouter initialEntries={["/library"]}>
        <CurrentRoute />
        <AudiobookPlayerBar />
        <PlayerBarSurface
          pathname="/library"
          currentEpisode={
            podcastVisible
              ? { id: 1, title: "Episode", audio_url: "blob:episode" }
              : null
          }
          currentFeed={null}
          isPlaying={false}
          isLoading={false}
          playbackPhase="idle"
          currentTime={0}
          duration={60}
          playbackRate={1}
          liveCaptions={{
            status: "idle",
            partialText: "",
            recentSegments: [],
            isAvailable: true,
          }}
          togglePlayPause={vi.fn()}
          skip={vi.fn()}
          seek={vi.fn()}
          stop={vi.fn()}
          setPlaybackRate={vi.fn()}
          startLiveCaptions={vi.fn()}
          stopLiveCaptions={vi.fn()}
        />
      </MemoryRouter>
    </StrictMode>
  );
}

beforeEach(() => {
  mocks.playback.mockReturnValue({
    book,
    chapter: book.chapters[0],
    contentOrigin: "remote",
    isReady: true,
    isPlaying: false,
    isLoading: false,
    errorCode: null,
    playbackRate: 1,
    positionSeconds: 0,
    durationSeconds: 60,
    stop: vi.fn(),
    toggle: vi.fn(),
    seek: vi.fn(),
    skip: vi.fn(),
  });
  webAudioOwnership.claim({
    kind: "audiobook-normal",
    ownerId: "book",
    stop: vi.fn(),
  });
});
afterEach(() => {
  cleanup();
  webAudioOwnership.retireActive();
  vi.clearAllMocks();
});

it("names the ready chapter action Transcript independently of the responsive text", () => {
  const chapters = (["ready", "generating", "failed", "missing"] as const).map(
    (status, index) => ({
      ...book.chapters[0]!,
      track_id: `chapter-${index}`,
      title: `Chapter ${index + 1}`,
      track_index: index,
      display_order: index,
      transcript_status: status,
    }),
  );
  mocks.playback.mockReturnValue({
    ...mocks.playback(),
    book: { ...book, chapters },
    chapter: chapters[0],
  });
  render(<Surfaces />);
  fireEvent.click(screen.getByRole("button", { name: "Chapters" }));

  const transcript = screen.getByRole("button", { name: "Transcript" });
  expect(transcript).toHaveTextContent(/^Transcript$/);
  expect(transcript).toHaveAttribute("aria-label", "Transcript");
  expect(screen.getByRole("button", { name: "Transcribing…" })).toBeDisabled();
  expect(
    screen.getByRole("button", { name: "Retry transcript" }),
  ).toBeEnabled();
  expect(
    screen.getByRole("button", { name: "Generate transcript" }),
  ).toBeEnabled();
});

it.each([false, true])(
  "opens Intensive after checkpoint only if Chapters is still open (closed: %s)",
  async (closed) => {
    const pending = Promise.withResolvers<boolean>();
    const chapter = {
      ...book.chapters[0]!,
      transcript_status: "ready" as const,
    };
    mocks.playback.mockReturnValue({
      ...mocks.playback(),
      book: { ...book, chapters: [chapter] },
      chapter,
      pauseForIntensive: () => pending.promise,
    });
    render(<Surfaces />);
    fireEvent.click(screen.getByRole("button", { name: "Chapters" }));
    fireEvent.click(screen.getByRole("button", { name: "Transcript" }));
    expect(screen.getByTestId("route")).toHaveTextContent(/^\/library$/);
    if (closed)
      fireEvent.click(
        screen.getByRole("button", { name: "Close chapter list" }),
      );
    await act(async () => pending.resolve(true));
    await waitFor(() =>
      expect(screen.getByTestId("route")).toHaveTextContent(
        closed ? /^\/library$/ : "/player/audiobook/book?origin=remote&track=0",
      ),
    );
  },
);

it("keeps upload notices above an audiobook bar when the podcast surface is inactive", () => {
  render(<Surfaces />);
  expect(screen.getByRole("button", { name: "Chapters" })).toBeInTheDocument();
  expect(clearance()).toBe("5rem");
  act(() => webAudioOwnership.retireActive());
  expect(clearance()).toBe("");
});

it("does not let a retiring podcast surface erase the audiobook's notice clearance", () => {
  const view = render(<Surfaces podcastVisible />);
  expect(clearance()).toBe("5rem");
  view.rerender(<Surfaces />);
  expect(clearance()).toBe("5rem");
  view.unmount();
  expect(clearance()).toBe("");
});
