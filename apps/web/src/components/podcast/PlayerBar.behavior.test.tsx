import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

const playerBarMocks = vi.hoisted(() => ({
  usePodcast: vi.fn(),
  usePodcastPlaybackProgress: vi.fn(),
  useOptionalDesktopRuntime: vi.fn<
    () => { desktopRuntimeMode?: string } | null
  >(() => null),
  getCurrentPodcastList: vi.fn(),
}));

vi.mock("../../context/PodcastContext", () => ({
  usePodcast: playerBarMocks.usePodcast,
  usePodcastPlaybackProgress: playerBarMocks.usePodcastPlaybackProgress,
}));

vi.mock("../../context/DesktopRuntimeContext", () => ({
  useOptionalDesktopRuntime: playerBarMocks.useOptionalDesktopRuntime,
}));

vi.mock("../../api/podcast", () => ({
  getCurrentPodcastList: playerBarMocks.getCurrentPodcastList,
}));

import PlayerBar, {
  PlayerBarSurface,
  type PlayerBarSurfaceProps,
} from "./PlayerBar";
import type {
  PodcastCurrentListResponse,
  PodcastPlaybackSourceOrder,
} from "../../api/podcast";

const episode = {
  id: 1,
  title: "Episode one",
  audio_url: "blob:episode-one",
};
const feed = { id: 10, title: "Feed" };

function makeCurrentList(): PodcastCurrentListResponse {
  return {
    source_type: "channel",
    source_id: "10",
    source_name: "Feed",
    order_mode: "ordered",
    current_episode_id: 1,
    current_episode: { episode, feed },
    upcoming: [
      {
        episode: {
          id: 2,
          title: "Episode two",
          audio_url: "blob:episode-two",
        },
        feed,
      },
    ],
    items: [
      { episode, feed },
      {
        episode: {
          id: 2,
          title: "Episode two",
          audio_url: "blob:episode-two",
        },
        feed,
      },
    ],
    is_complete: true,
  };
}

function renderSurface(
  loadCurrentList: () => Promise<PodcastCurrentListResponse>,
  playEpisode = vi.fn(),
  liveCaptions = {
    status: "idle",
    partialText: "",
    recentSegments: [] as string[],
    isAvailable: true,
  },
  progressOverrides: {
    currentTime?: number;
    duration?: number;
    seek?: (seconds: number) => void;
  } = {},
  playbackOverrides: {
    isPlaying?: boolean;
    isLoading?: boolean;
    playbackPhase?: PlayerBarSurfaceProps["playbackPhase"];
    playbackRate?: number;
    togglePlayPause?: () => void;
    skip?: (seconds: number) => void;
    setPlaybackRate?: (rate: number) => void;
    startLiveCaptions?: () => void | Promise<void>;
    stopLiveCaptions?: () => void | Promise<void>;
  } = {},
) {
  return render(
    <PlayerBarSurface
      pathname="/library"
      currentEpisode={episode}
      currentFeed={feed}
      isPlaying={playbackOverrides.isPlaying ?? true}
      isLoading={playbackOverrides.isLoading ?? false}
      playbackPhase={playbackOverrides.playbackPhase ?? "playing"}
      currentTime={progressOverrides.currentTime ?? 12}
      duration={progressOverrides.duration ?? 120}
      playbackRate={playbackOverrides.playbackRate ?? 1}
      liveCaptions={liveCaptions}
      togglePlayPause={playbackOverrides.togglePlayPause ?? vi.fn()}
      skip={playbackOverrides.skip ?? vi.fn()}
      seek={progressOverrides.seek ?? vi.fn()}
      stop={vi.fn()}
      setPlaybackRate={playbackOverrides.setPlaybackRate ?? vi.fn()}
      playEpisode={playEpisode}
      loadCurrentList={loadCurrentList}
      startLiveCaptions={playbackOverrides.startLiveCaptions ?? vi.fn()}
      stopLiveCaptions={playbackOverrides.stopLiveCaptions ?? vi.fn()}
    />,
  );
}

describe("PlayerBar behavior", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    playerBarMocks.useOptionalDesktopRuntime.mockReturnValue(null);
    playerBarMocks.usePodcastPlaybackProgress.mockReturnValue({
      currentTime: 12,
      duration: 120,
    });
  });

  it("shows an explicit reconnecting state while recovery is in progress", () => {
    renderSurface(
      async () => makeCurrentList(),
      vi.fn(),
      undefined,
      undefined,
      {
        isPlaying: false,
        isLoading: true,
        playbackPhase: "recovering",
      },
    );

    const reconnectingStatuses = screen.getAllByRole("status");
    expect(reconnectingStatuses).not.toHaveLength(0);
    reconnectingStatuses.forEach((status) => {
      expect(status).toHaveTextContent("Reconnecting…");
    });
  });

  it("keeps desktop playback controls centered independently of title and trailing actions", () => {
    renderSurface(vi.fn(async () => makeCurrentList()));

    const desktopBar = screen.getByTestId("desktop-podcast-player-bar");
    const centerControls = screen.getByTestId(
      "desktop-podcast-playback-controls",
    );
    const titleScroller = screen.getByTestId("desktop-podcast-title");
    const trailingControls = screen.getByTestId(
      "desktop-podcast-trailing-controls",
    );

    expect(desktopBar).toHaveClass(
      "grid",
      "grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]",
    );
    expect(centerControls).toHaveClass("justify-self-center");
    expect(trailingControls).toHaveClass("justify-self-end");
    expect(titleScroller).toHaveClass(
      "overflow-x-auto",
      "overscroll-x-contain",
      "whitespace-nowrap",
      "no-scrollbar",
    );
    expect(titleScroller).not.toHaveClass("truncate");
  });

  it("uses matching round icon buttons for desktop list, speed, and Live CC actions", () => {
    renderSurface(vi.fn(async () => makeCurrentList()));

    const trailingControls = screen.getByTestId(
      "desktop-podcast-trailing-controls",
    );
    const [listButton, speedButton, liveCaptionButton] =
      within(trailingControls).getAllByRole("button");

    [listButton, speedButton, liveCaptionButton].forEach((button) => {
      expect(button).toHaveClass("rounded-full", "p-2");
    });
  });

  it("expands desktop speed controls inline and adjusts in 0.1x steps", async () => {
    const user = userEvent.setup();
    const setPlaybackRate = vi.fn();
    renderSurface(
      vi.fn(async () => makeCurrentList()),
      undefined,
      undefined,
      undefined,
      { playbackRate: 1.2, setPlaybackRate },
    );

    const trailingControls = screen.getByTestId(
      "desktop-podcast-trailing-controls",
    );
    const speedButton = within(trailingControls).getAllByRole("button")[1];
    await user.click(speedButton);

    expect(
      within(trailingControls).queryByRole("button", { name: "0.5x" }),
    ).not.toBeInTheDocument();
    expect(
      within(trailingControls).getByTestId("desktop-podcast-speed-stepper"),
    ).toBeInTheDocument();

    await user.click(
      within(trailingControls).getByRole("button", {
        name: "Increase playback speed",
      }),
    );
    await user.click(
      within(trailingControls).getByRole("button", {
        name: "Decrease playback speed",
      }),
    );

    expect(setPlaybackRate).toHaveBeenNthCalledWith(1, 1.3);
    expect(setPlaybackRate).toHaveBeenNthCalledWith(2, 1.1);
  });

  it.each([
    ["-", 0.5],
    ["_", 0.5],
    ["+", 0.75],
    ["=", 0.75],
  ] as const)(
    "uses the intensive-listening %s shortcut and playback-rate steps",
    (key, expectedRate) => {
      const setPlaybackRate = vi.fn();
      renderSurface(
        vi.fn(async () => makeCurrentList()),
        undefined,
        undefined,
        undefined,
        { playbackRate: 0.6, setPlaybackRate },
      );

      fireEvent.keyDown(window, {
        key,
        shiftKey: key === "+" || key === "_",
      });

      expect(setPlaybackRate).toHaveBeenCalledWith(expectedRate);
    },
  );

  it("shows speed feedback until two seconds after the last shortcut", () => {
    vi.useFakeTimers();
    try {
      renderSurface(
        vi.fn(async () => makeCurrentList()),
        undefined,
        undefined,
        undefined,
        { playbackRate: 0.6 },
      );

      expect(
        screen.queryByTestId("desktop-podcast-speed-stepper"),
      ).not.toBeInTheDocument();

      fireEvent.keyDown(window, { key: "+", shiftKey: true });
      expect(
        screen.getByTestId("desktop-podcast-speed-stepper"),
      ).toBeInTheDocument();

      act(() => vi.advanceTimersByTime(1500));
      fireEvent.keyDown(window, { key: "-" });
      act(() => vi.advanceTimersByTime(1999));
      expect(
        screen.getByTestId("desktop-podcast-speed-stepper"),
      ).toBeInTheDocument();

      act(() => vi.advanceTimersByTime(1));
      expect(
        screen.queryByTestId("desktop-podcast-speed-stepper"),
      ).not.toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("cancels automatic speed collapse after manual interaction", () => {
    vi.useFakeTimers();
    try {
      renderSurface(
        vi.fn(async () => makeCurrentList()),
        undefined,
        undefined,
        undefined,
        { playbackRate: 0.6 },
      );

      fireEvent.keyDown(window, { key: "+", shiftKey: true });
      fireEvent.click(
        screen.getByRole("button", { name: "Increase playback speed" }),
      );
      act(() => vi.advanceTimersByTime(2000));

      expect(
        screen.getByTestId("desktop-podcast-speed-stepper"),
      ).toBeInTheDocument();
    } finally {
      vi.useRealTimers();
    }
  });

  it("leaves speed shortcuts available in editable fields and browser combinations", () => {
    const setPlaybackRate = vi.fn();
    renderSurface(
      vi.fn(async () => makeCurrentList()),
      undefined,
      undefined,
      undefined,
      { setPlaybackRate },
    );
    const input = document.createElement("input");
    document.body.append(input);

    fireEvent.keyDown(input, { key: "+" });
    fireEvent.keyDown(window, { key: "+", ctrlKey: true });
    fireEvent.keyDown(window, { key: "-", metaKey: true });
    fireEvent.keyDown(window, { key: "=", altKey: true });

    expect(setPlaybackRate).not.toHaveBeenCalled();
    input.remove();
  });

  it("starts Live CC with C and ignores key repeat or browser combinations", () => {
    const startLiveCaptions = vi.fn();
    renderSurface(
      vi.fn(async () => makeCurrentList()),
      undefined,
      undefined,
      undefined,
      { startLiveCaptions },
    );
    const input = document.createElement("input");
    document.body.append(input);

    fireEvent.keyDown(input, { key: "c" });
    fireEvent.keyDown(window, { key: "c", ctrlKey: true });
    fireEvent.keyDown(window, { key: "c" });
    fireEvent.keyDown(window, { key: "c", repeat: true });

    expect(startLiveCaptions).toHaveBeenCalledTimes(1);
    input.remove();
  });

  it("stops active Live CC with C", () => {
    const stopLiveCaptions = vi.fn();
    renderSurface(
      vi.fn(async () => makeCurrentList()),
      undefined,
      {
        status: "listening",
        partialText: "Current caption",
        recentSegments: [],
        isAvailable: true,
      },
      undefined,
      { stopLiveCaptions },
    );

    fireEvent.keyDown(window, { key: "C", shiftKey: true });

    expect(stopLiveCaptions).toHaveBeenCalledTimes(1);
  });

  it("automatically scrolls an overflowing desktop title", async () => {
    renderSurface(vi.fn(async () => makeCurrentList()));

    const titleViewport = screen.getByTestId("desktop-podcast-title");
    const titleTrack = screen.getByTestId("desktop-podcast-title-track");
    Object.defineProperty(titleViewport, "clientWidth", {
      configurable: true,
      value: 180,
    });
    Object.defineProperty(titleTrack, "scrollWidth", {
      configurable: true,
      value: 420,
    });

    fireEvent(window, new Event("resize"));

    await waitFor(() => {
      expect(titleTrack).toHaveClass("podcast-title-marquee");
    });
    expect(
      titleTrack.style.getPropertyValue("--podcast-title-scroll-distance"),
    ).toBe("-240px");
    expect(
      titleTrack.style.getPropertyValue("--podcast-title-scroll-duration"),
    ).not.toBe("");
  });

  it("lets the focused title scroller keep horizontal arrows for scrolling", () => {
    const skip = vi.fn();
    renderSurface(
      vi.fn(async () => makeCurrentList()),
      undefined,
      undefined,
      undefined,
      { skip },
    );

    const titleScroller = screen.getByTestId("desktop-podcast-title");
    titleScroller.focus();
    fireEvent.keyDown(titleScroller, { key: "ArrowLeft" });
    fireEvent.keyDown(titleScroller, { key: "ArrowRight" });

    expect(skip).not.toHaveBeenCalled();
  });

  it("shows that playback can be retried after recovery is exhausted", () => {
    renderSurface(
      async () => makeCurrentList(),
      vi.fn(),
      undefined,
      undefined,
      {
        isPlaying: false,
        isLoading: false,
        playbackPhase: "failed",
      },
    );

    expect(screen.getAllByRole("status")[0]).toHaveTextContent(
      "Playback interrupted — retry",
    );
    expect(
      screen.getByRole("button", { name: "Retry podcast playback" }),
    ).toBeEnabled();
  });

  it("shows the target timestamp while hovering and seeks to that position", () => {
    const seek = vi.fn();
    renderSurface(
      vi.fn(async () => makeCurrentList()),
      vi.fn(),
      undefined,
      {
        currentTime: 600,
        duration: 3600,
        seek,
      },
    );

    const progressBar = screen.getByRole("slider", {
      name: "Podcast playback position",
    });
    vi.spyOn(progressBar, "getBoundingClientRect").mockReturnValue({
      x: 100,
      y: 0,
      left: 100,
      right: 700,
      top: 0,
      bottom: 8,
      width: 600,
      height: 8,
      toJSON: () => ({}),
    });

    fireEvent.mouseMove(progressBar, { clientX: 320 });

    expect(screen.getByRole("tooltip")).toHaveTextContent("22:00");

    fireEvent.click(progressBar, { clientX: 320 });
    expect(seek).toHaveBeenCalledWith(1320);

    fireEvent.mouseLeave(progressBar);
    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });

  it("keeps focused progress-slider arrow handling from seeking twice", () => {
    const seek = vi.fn();
    const skip = vi.fn();
    renderSurface(
      vi.fn(async () => makeCurrentList()),
      undefined,
      undefined,
      { seek },
      { skip },
    );

    fireEvent.keyDown(
      screen.getByRole("slider", { name: "Podcast playback position" }),
      { key: "ArrowRight" },
    );

    expect(seek).toHaveBeenCalledWith(17);
    expect(skip).not.toHaveBeenCalled();
  });

  it("toggles playback on repeated bare Space without hijacking controls", () => {
    const togglePlayPause = vi.fn();
    renderSurface(
      vi.fn(async () => makeCurrentList()),
      undefined,
      undefined,
      {},
      { togglePlayPause },
    );

    fireEvent.keyDown(window, { key: " ", code: "Space" });
    fireEvent.keyDown(window, { key: " ", code: "Space" });
    expect(togglePlayPause).toHaveBeenCalledTimes(2);

    const currentListButton = screen.getByRole("button", {
      name: "Open current podcast list",
    });
    fireEvent.keyDown(currentListButton, { key: " ", code: "Space" });
    expect(togglePlayPause).toHaveBeenCalledTimes(2);
  });

  it("seeks backward and forward with global horizontal arrow keys", () => {
    const skip = vi.fn();
    renderSurface(
      vi.fn(async () => makeCurrentList()),
      undefined,
      undefined,
      {},
      { skip },
    );

    fireEvent.keyDown(window, { key: "ArrowLeft" });
    fireEvent.keyDown(window, { key: "ArrowRight" });

    const currentListButton = screen.getByRole("button", {
      name: "Open current podcast list",
    });
    currentListButton.focus();
    fireEvent.keyDown(currentListButton, { key: "ArrowLeft" });

    expect(skip).toHaveBeenNthCalledWith(1, -5);
    expect(skip).toHaveBeenNthCalledWith(2, 5);
    expect(skip).toHaveBeenNthCalledWith(3, -5);
  });

  it("accelerates repeated button seeks from 5s to 10s and 30s", () => {
    vi.useFakeTimers();
    try {
      const skip = vi.fn();
      renderSurface(
        vi.fn(async () => makeCurrentList()),
        undefined,
        undefined,
        {},
        { playbackRate: 0.5, skip },
      );
      const backButton = screen.getByRole("button", { name: "Back 5s" });

      for (let pressCount = 0; pressCount < 5; pressCount += 1) {
        fireEvent.click(backButton);
      }
      expect(skip.mock.calls.slice(0, 5)).toEqual([
        [-5],
        [-5],
        [-5],
        [-5],
        [-5],
      ]);
      expect(backButton).toHaveAccessibleName("Back 10s");

      for (let pressCount = 0; pressCount < 3; pressCount += 1) {
        fireEvent.click(backButton);
      }
      expect(skip.mock.calls.slice(5, 8)).toEqual([[-10], [-10], [-10]]);
      expect(backButton).toHaveAccessibleName("Back 30s");

      fireEvent.click(backButton);
      expect(skip).toHaveBeenNthCalledWith(9, -30);

      act(() => vi.advanceTimersByTime(1000));
      expect(backButton).toHaveAccessibleName("Back 5s");
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("shares seek acceleration across arrows and buttons and resets on direction change", () => {
    vi.useFakeTimers();
    try {
      const skip = vi.fn();
      renderSurface(
        vi.fn(async () => makeCurrentList()),
        undefined,
        undefined,
        {},
        { skip },
      );

      for (let pressCount = 0; pressCount < 5; pressCount += 1) {
        fireEvent.keyDown(window, { key: "ArrowRight" });
      }
      fireEvent.click(screen.getByRole("button", { name: "Forward 10s" }));
      fireEvent.keyDown(window, { key: "ArrowLeft" });

      expect(skip).toHaveBeenNthCalledWith(6, 10);
      expect(skip).toHaveBeenNthCalledWith(7, -5);
      expect(
        screen.getByRole("button", { name: "Forward 5s" }),
      ).toBeInTheDocument();
    } finally {
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });

  it("does not hijack horizontal arrows in editable controls", () => {
    const skip = vi.fn();
    renderSurface(
      vi.fn(async () => makeCurrentList()),
      undefined,
      undefined,
      {},
      { skip },
    );
    const input = document.createElement("input");
    document.body.append(input);

    fireEvent.keyDown(input, { key: "ArrowLeft" });
    fireEvent.keyDown(input, { key: "ArrowRight" });
    fireEvent.keyDown(window, { key: "ArrowLeft", altKey: true });
    fireEvent.keyDown(window, { key: "ArrowRight", shiftKey: true });
    const claimedArrow = new KeyboardEvent("keydown", {
      key: "ArrowRight",
      bubbles: true,
      cancelable: true,
    });
    claimedArrow.preventDefault();
    window.dispatchEvent(claimedArrow);

    expect(skip).not.toHaveBeenCalled();
    input.remove();
  });

  it("waits for the first payload before opening the current-list panel", async () => {
    const user = userEvent.setup();
    let resolveList: ((list: PodcastCurrentListResponse) => void) | undefined;
    const loadCurrentList = vi.fn(
      () =>
        new Promise<PodcastCurrentListResponse>((resolve) => {
          resolveList = resolve;
        }),
    );

    renderSurface(loadCurrentList);

    await user.click(
      screen.getByRole("button", { name: "Open current podcast list" }),
    );

    expect(loadCurrentList).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("dialog", { name: "Current podcast list" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByText("Loading current list..."),
    ).not.toBeInTheDocument();

    await act(async () => {
      resolveList?.(makeCurrentList());
    });

    const panel = await screen.findByRole("dialog", {
      name: "Current podcast list",
    });
    expect(within(panel).getByText("Episode one")).toBeInTheDocument();
    expect(
      screen.queryByText("Loading current list..."),
    ).not.toBeInTheDocument();
  });

  it("keeps populated current-list content visible across parent rerenders", async () => {
    const user = userEvent.setup();
    const firstLoader = vi.fn(async () => makeCurrentList());
    const { rerender } = renderSurface(firstLoader);

    await user.click(
      screen.getByRole("button", { name: "Open current podcast list" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Current podcast list",
    });
    expect(within(panel).getByText("Episode one")).toBeInTheDocument();

    const secondLoader = vi.fn(async () => makeCurrentList());
    rerender(
      <PlayerBarSurface
        pathname="/library"
        currentEpisode={episode}
        currentFeed={feed}
        isPlaying={true}
        isLoading={false}
        playbackPhase="playing"
        currentTime={13}
        duration={120}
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
        playEpisode={vi.fn()}
        loadCurrentList={secondLoader}
        startLiveCaptions={vi.fn()}
        stopLiveCaptions={vi.fn()}
      />,
    );

    const rerenderedPanel = screen.getByRole("dialog", {
      name: "Current podcast list",
    });
    expect(
      within(rerenderedPanel).getByText("Episode one"),
    ).toBeInTheDocument();
    expect(
      screen.queryByText("Loading current list..."),
    ).not.toBeInTheDocument();
  });

  it("preserves current-list source order in channel playback context when selecting an item", async () => {
    const user = userEvent.setup();
    const playEpisode = vi.fn();
    const sourceOrder = {
      progress_filter: "unfinished",
      query: "focus",
    } satisfies PodcastPlaybackSourceOrder;
    const loadCurrentList = vi.fn(
      async (): Promise<PodcastCurrentListResponse> => ({
        ...makeCurrentList(),
        source_order: sourceOrder,
      }),
    );

    renderSurface(loadCurrentList, playEpisode);

    await user.click(
      screen.getByRole("button", { name: "Open current podcast list" }),
    );
    const panel = await screen.findByRole("dialog", {
      name: "Current podcast list",
    });
    await user.click(
      within(panel).getByRole("button", { name: /Episode two/ }),
    );

    expect(playEpisode).toHaveBeenCalledTimes(1);
    expect(playEpisode.mock.calls[0][4]).toEqual(
      expect.objectContaining({
        mode: "channel",
        sourceOrder,
      }),
    );
  });

  it("keeps long desktop live captions readable without clipping", () => {
    const completedCaption =
      "This completed caption is intentionally long enough to wrap across several lines in the desktop Live CC popup without being truncated.";
    const partialCaption =
      "This current caption is also intentionally long so the popup must grow and provide scrolling rather than hiding everything after two lines.";

    renderSurface(
      vi.fn(async () => makeCurrentList()),
      vi.fn(),
      {
        status: "listening",
        partialText: partialCaption,
        recentSegments: [completedCaption],
        isAvailable: true,
      },
    );

    const completedCaptionElement = screen.getByText(completedCaption);
    const partialCaptionElement = screen.getByText(partialCaption);
    const captionRegion = partialCaptionElement.parentElement?.parentElement;
    const panel = screen.getByText(/Live captions · listening/i).parentElement
      ?.parentElement;

    expect(completedCaptionElement.className).not.toContain("line-clamp");
    expect(partialCaptionElement.className).not.toContain("line-clamp");
    expect(captionRegion?.className).toContain("overflow-y-auto");
    expect(panel?.className.split(" ")).not.toContain("h-[9.5rem]");
  });

  it("opens the current list from the local playback queue in Local-Only mode", async () => {
    const user = userEvent.setup();
    const playEpisode = vi.fn();
    const firstEpisode = {
      id: 1,
      title: "Episode one",
      audio_url: "blob:episode-one",
      image_url: null,
    };
    const secondEpisode = {
      id: 2,
      title: "Episode two",
      audio_url: "blob:episode-two",
      image_url: null,
    };
    playerBarMocks.useOptionalDesktopRuntime.mockReturnValue({
      desktopRuntimeMode: "local-only",
    });
    playerBarMocks.usePodcast.mockReturnValue({
      currentEpisode: firstEpisode,
      currentFeed: feed,
      currentPlaybackQueue: [
        { episode: firstEpisode, feed },
        { episode: secondEpisode, feed },
      ],
      currentPlaybackQueueIndex: 0,
      currentPlaybackContext: {
        mode: "playlist",
        playlistId: "local_playlist_1",
        playlistName: "Local Queue",
      },
      playbackErrorEpisodeId: null,
      isPlaying: true,
      isLoading: false,
      playbackRate: 1,
      downloadState: {},
      offlineEpisodes: new Set(),
      storageInfo: null,
      finishedEpisodes: new Set(),
      playEpisode,
      togglePlayPause: vi.fn(),
      skip: vi.fn(),
      seek: vi.fn(),
      stop: vi.fn(),
      setPlaybackRate: vi.fn(),
      startDownload: vi.fn(),
      cancelDownload: vi.fn(),
      removeDownload: vi.fn(),
      clearAllDownloads: vi.fn(),
      liveCaptions: {
        status: "idle",
        partialText: "",
        recentSegments: [],
        isAvailable: true,
      },
      startLiveCaptions: vi.fn(),
      stopLiveCaptions: vi.fn(),
      clearLiveCaptions: vi.fn(),
    });

    render(
      <MemoryRouter initialEntries={["/podcast/feed/10"]}>
        <PlayerBar />
      </MemoryRouter>,
    );

    await user.click(
      screen.getByRole("button", { name: "Open current podcast list" }),
    );

    expect(playerBarMocks.getCurrentPodcastList).not.toHaveBeenCalled();
    const panels = await screen.findAllByRole("dialog", {
      name: "Current podcast list",
    });
    const panel = panels[0];
    expect(within(panel).getByText("Episode two")).toBeInTheDocument();

    await user.click(
      within(panel).getByRole("button", { name: /Episode two/ }),
    );

    expect(playEpisode).toHaveBeenCalledWith(
      secondEpisode,
      feed,
      0,
      null,
      expect.objectContaining({
        mode: "playlist",
        playlistId: "local_playlist_1",
      }),
    );
  });
});
