import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { PlayerBarSurface } from "./PlayerBar";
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
) {
  return render(
    <PlayerBarSurface
      pathname="/library"
      navigate={vi.fn()}
      currentEpisode={episode}
      currentFeed={feed}
      isPlaying={true}
      isLoading={false}
      currentTime={12}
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
      playEpisode={playEpisode}
      loadCurrentList={loadCurrentList}
      startLiveCaptions={vi.fn()}
      stopLiveCaptions={vi.fn()}
    />,
  );
}

describe("PlayerBar current list behavior", () => {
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

    await user.click(screen.getByRole("button", { name: "Open current podcast list" }));

    expect(loadCurrentList).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByRole("dialog", { name: "Current podcast list" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Loading current list...")).not.toBeInTheDocument();

    await act(async () => {
      resolveList?.(makeCurrentList());
    });

    const panel = await screen.findByRole("dialog", {
      name: "Current podcast list",
    });
    expect(within(panel).getByText("Episode one")).toBeInTheDocument();
    expect(screen.queryByText("Loading current list...")).not.toBeInTheDocument();
  });

  it("keeps populated current-list content visible across parent rerenders", async () => {
    const user = userEvent.setup();
    const firstLoader = vi.fn(async () => makeCurrentList());
    const { rerender } = renderSurface(firstLoader);

    await user.click(screen.getByRole("button", { name: "Open current podcast list" }));
    const panel = await screen.findByRole("dialog", {
      name: "Current podcast list",
    });
    expect(within(panel).getByText("Episode one")).toBeInTheDocument();

    const secondLoader = vi.fn(async () => makeCurrentList());
    rerender(
      <PlayerBarSurface
        pathname="/library"
        navigate={vi.fn()}
        currentEpisode={episode}
        currentFeed={feed}
        isPlaying={true}
        isLoading={false}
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
    expect(within(rerenderedPanel).getByText("Episode one")).toBeInTheDocument();
    expect(screen.queryByText("Loading current list...")).not.toBeInTheDocument();
  });

  it("preserves current-list source order in channel playback context when selecting an item", async () => {
    const user = userEvent.setup();
    const playEpisode = vi.fn();
    const sourceOrder = {
      progress_filter: "unfinished",
      query: "focus",
    } satisfies PodcastPlaybackSourceOrder;
    const loadCurrentList = vi.fn(async (): Promise<PodcastCurrentListResponse> => ({
      ...makeCurrentList(),
      source_order: sourceOrder,
    }));

    renderSurface(loadCurrentList, playEpisode);

    await user.click(screen.getByRole("button", { name: "Open current podcast list" }));
    const panel = await screen.findByRole("dialog", {
      name: "Current podcast list",
    });
    await user.click(within(panel).getByRole("button", { name: /Episode two/ }));

    expect(playEpisode).toHaveBeenCalledTimes(1);
    expect(playEpisode.mock.calls[0][4]).toEqual(
      expect.objectContaining({
        mode: "channel",
        sourceOrder,
      }),
    );
  });

});
