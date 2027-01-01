import { StrictMode } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { AudiobookBook } from "@noquitlingo/api";

const mocks = vi.hoisted(() => ({
  playback: vi.fn(),
  transcribe: vi.fn(),
  localOnly: false,
}));
vi.mock("../../context/AudiobookPlaybackContext", () => ({
  useAudiobookPlayback: mocks.playback,
}));
vi.mock("../../context/DesktopRuntimeContext", () => ({
  useOptionalDesktopRuntime: () =>
    mocks.localOnly ? { desktopRuntimeMode: "local-only" } : undefined,
}));
vi.mock("../../api/audiobook", async (original) => ({
  ...(await original<typeof import("../../api/audiobook")>()),
  transcribeAudiobook: mocks.transcribe,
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
  mocks.localOnly = false;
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

it("explains HTTP refusal instead of offering an ineffective retry", () => {
  mocks.playback.mockReturnValue({
    ...mocks.playback(),
    isReady: false,
    errorCode: "insecure_audio_source",
  });
  render(<Surfaces />);
  expect(screen.getAllByText("HTTPS audio required").length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: "Try audio again" })).toBeNull();
  const controls = within(
    screen.getByTestId("desktop-podcast-playback-controls"),
  );
  expect(
    controls
      .getByRole("button", { name: "HTTPS audio required" })
      .hasAttribute("disabled"),
  ).toBe(true);
});

it("tries the next chapter instead of retrying the finished chapter", () => {
  const playNext = vi.fn();
  const retry = vi.fn();
  mocks.playback.mockReturnValue({
    ...mocks.playback(),
    errorCode: "next_chapter_offline",
    playNext,
    retry,
  });
  render(<Surfaces />);
  const controls = within(
    screen.getByTestId("desktop-podcast-playback-controls"),
  );
  fireEvent.click(controls.getByRole("button", { name: "Try audio again" }));
  expect(playNext).toHaveBeenCalledOnce();
  expect(retry).not.toHaveBeenCalled();
});

it("uses icon-only transcript actions with hover and accessible labels", () => {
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

  const chaptersPanel = within(
    screen.getByRole("dialog", { name: "Chapters" }),
  );
  for (const [name, disabled] of [
    ["Study with transcript", false],
    ["Transcribing…", true],
    ["Retry transcript", false],
    ["Generate transcript", false],
  ] as const) {
    const action = chaptersPanel.getByRole("button", { name });
    expect(action).not.toHaveTextContent(/\S/);
    expect(action.closest("[title]")).toHaveAttribute("title", name);
    if (disabled) expect(action).toBeDisabled();
    else expect(action).toBeEnabled();
  }
  expect(
    chaptersPanel.queryByRole("button", { name: /^More options/ }),
  ).not.toBeInTheDocument();
  expect(
    chaptersPanel.queryByRole("button", { name: "Open study player" }),
  ).not.toBeInTheDocument();
});

it.each([
  ["missing", "Generate transcript"],
  ["failed", "Retry transcript"],
] as const)(
  "plays a %s chapter normally and transcribes only on request",
  async (transcript_status, name) => {
    const playChapter = vi.fn();
    const pauseForIntensive = vi.fn();
    const chapter = { ...book.chapters[0]!, transcript_status };
    const selectedBook = { ...book, chapters: [chapter] };
    mocks.playback.mockReturnValue({
      ...mocks.playback(),
      book: selectedBook,
      chapter,
      playChapter,
      pauseForIntensive,
    });
    render(<Surfaces />);
    fireEvent.click(screen.getByRole("button", { name: "Chapters" }));
    const chaptersPanel = within(
      screen.getByRole("dialog", { name: "Chapters" }),
    );

    await act(async () => {
      fireEvent.click(
        chaptersPanel.getByRole("button", { name: /^1 · Chapter/ }),
      );
    });
    expect(playChapter).toHaveBeenCalledExactlyOnceWith(selectedBook, chapter, {
      contentOrigin: "remote",
      startPositionSeconds: 0,
    });
    expect(mocks.transcribe).not.toHaveBeenCalled();
    expect(
      chaptersPanel.queryByRole("button", { name: /study/i }),
    ).not.toBeInTheDocument();

    await act(async () => {
      fireEvent.click(chaptersPanel.getByRole("button", { name }));
    });
    expect(mocks.transcribe).toHaveBeenCalledExactlyOnceWith(
      "book",
      0,
      false,
      "remote",
    );
    expect(pauseForIntensive).not.toHaveBeenCalled();
    expect(screen.getByTestId("route")).toHaveTextContent(/^\/library$/);
    expect(screen.getByRole("dialog", { name: "Chapters" })).toBeVisible();
  },
);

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
    fireEvent.click(
      screen.getByRole("button", { name: "Study with transcript" }),
    );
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

it("opens the chosen ready chapter instead of the chapter playing normally", async () => {
  const pauseForIntensive = vi.fn().mockResolvedValue(true);
  const second = {
    ...book.chapters[0]!,
    track_id: "second",
    track_index: 1,
    display_order: 1,
    title: "Second",
    transcript_status: "ready" as const,
  };
  mocks.playback.mockReturnValue({
    ...mocks.playback(),
    book: { ...book, chapters: [book.chapters[0]!, second] },
    pauseForIntensive,
  });
  render(<Surfaces />);
  fireEvent.click(screen.getByRole("button", { name: "Chapters" }));
  fireEvent.click(
    screen.getByRole("button", { name: "Study with transcript" }),
  );
  await waitFor(() =>
    expect(screen.getByTestId("route")).toHaveTextContent(
      "/player/audiobook/book?origin=remote&track=1",
    ),
  );
  expect(pauseForIntensive).toHaveBeenCalledOnce();
  expect(mocks.transcribe).not.toHaveBeenCalled();
});

it("keeps generation separate without linking Local-Only to gated Intensive Listening", () => {
  mocks.localOnly = true;
  mocks.playback.mockReturnValue({
    ...mocks.playback(),
    book: {
      ...book,
      chapters: [
        book.chapters[0]!,
        {
          ...book.chapters[0]!,
          track_id: "ready",
          track_index: 1,
          display_order: 1,
          title: "Ready chapter",
          transcript_status: "ready",
        },
      ],
    },
  });
  render(<Surfaces />);
  fireEvent.click(screen.getByRole("button", { name: "Chapters" }));
  expect(
    screen.queryByRole("button", { name: /study/i }),
  ).not.toBeInTheDocument();
  expect(
    screen.getByRole("button", { name: "Generate transcript" }),
  ).toBeEnabled();
});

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
