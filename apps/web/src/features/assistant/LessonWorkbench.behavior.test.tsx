import { useSyncExternalStore } from "react";
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import {
  podcastApi,
  studyBasketApi,
  type PodcastEpisode,
} from "@noquitlingo/api";
import {
  AssistantLesson,
  createAssistantSession,
} from "@noquitlingo/shared/assistant";
import { ToastProvider } from "../../components/ui/Toast";
import { LessonWorkbench } from "./LessonWorkbench";

vi.mock("@noquitlingo/shared/client-policy", () => ({
  useClientCapabilities: () => ({
    features: {
      live_assistant: {
        state: "available",
        surface: "fixture",
        models: [],
      },
    },
  }),
}));

afterEach(() => vi.restoreAllMocks());
it("takes a blocked word tool through a followed show to an actual episode and sentence, without saving anything automatically", async () => {
  const user = userEvent.setup();
  const owner = new AssistantLesson("web", () => "en-US");
  const forbidden = () => {
    throw Error("Unexpected session or media access");
  };
  const controller = createAssistantSession({
    mode: "lab",
    platform: "web",
    lesson: owner,
    origin: "http://localhost",
    currentOrigin: () => "http://localhost",
    getToken: forbidden,
    cameraAvailable: false,
    liveAudio: {
      prepare: forbidden,
      capture: forbidden,
      releaseCapture: forbidden,
      output: forbidden,
      flush: forbidden,
      silence: forbidden,
      close: forbidden,
    },
    notice: forbidden,
  });
  function Host() {
    const state = useSyncExternalStore(controller.subscribe, controller.get);
    return (
      <LessonWorkbench owner={owner} controller={controller} state={state} />
    );
  }
  const show = {
    id: 7,
    title: "Harbor Radio",
    rss_url: "https://example.invalid/feed",
  };
  const ready: PodcastEpisode = {
    id: 21,
    guid: "ep21",
    title: "A moonlit harbor",
    audio_url: "https://example.invalid/fixture",
    transcript_status: "completed",
  };
  const shows = vi
    .spyOn(podcastApi, "getSubscriptions")
    .mockResolvedValue([show]);
  vi.spyOn(podcastApi, "getRecentlyPlayed").mockResolvedValue([]);
  vi.spyOn(podcastApi, "getFeed").mockImplementation(
    async (_id, _limit, offset) => ({
      feed: show,
      is_subscribed: true,
      total_episodes: 25,
      episodes: offset
        ? [ready]
        : [
            {
              ...ready,
              id: 20,
              title: "Not transcribed",
              transcript_status: "none",
            },
          ],
    }),
  );
  const player = vi.spyOn(podcastApi, "getPlayerContent").mockResolvedValue({
    id: "podcast:21",
    source_type: "podcast",
    title: ready.title,
    audio_url: ready.audio_url,
    metadata: { transcript_revision: "r1" },
    blocks: [
      {
        type: "audio_segment",
        start_time: 0,
        end_time: 3,
        text: "The lantern glows.",
      },
    ],
  });
  const save = vi.spyOn(studyBasketApi, "save").mockImplementation(forbidden);
  render(
    <ToastProvider>
      <Host />
    </ToastProvider>,
  );
  await user.click(
    screen.getByRole("button", { name: "Try a tool without connecting" }),
  );
  const tools = screen.getByRole("combobox", { name: /Tool to try/ });
  expect(within(tools).getAllByRole("option")).toHaveLength(20);
  expect(screen.getByRole("button", { name: "Find highlights" })).toBeEnabled();
  await user.selectOptions(tools, "save_word");
  expect(
    screen.getByText(
      "Open a podcast lesson to save a word from its transcript.",
    ),
  ).toBeVisible();
  expect(shows).not.toHaveBeenCalled();
  await user.click(
    screen.getByRole("button", { name: "Browse episodes for this tool" }),
  );
  await user.selectOptions(
    screen.getByRole("combobox", { name: "Browse episodes from" }),
    await screen.findByRole("option", { name: show.title }),
  );
  expect(
    await screen.findByText(
      /No playable episodes with transcripts on this page/,
    ),
  ).toBeVisible();
  expect(
    screen.queryByRole("button", { name: "Open Not transcribed" }),
  ).toBeNull();
  await user.click(screen.getByRole("button", { name: "More episodes" }));
  const open = await screen.findByRole("button", {
    name: "Open A moonlit harbor",
  });
  expect(player).not.toHaveBeenCalled();
  await user.click(open);
  const words = await screen.findByRole("combobox", {
    name: "Word from this sentence",
  });
  expect(
    within(words)
      .getAllByRole("option")
      .map((o) => o.textContent),
  ).toEqual(["Choose a word…", "the", "lantern", "glows"]);
  expect(screen.getByRole("button", { name: "Save a word" })).toBeDisabled();
  await user.selectOptions(words, "lantern");
  expect(
    screen.getByRole("button", { name: "Save “lantern” to lesson vocabulary" }),
  ).toBeEnabled();
  expect(save).not.toHaveBeenCalled();
  expect(controller.get().state).toBe("idle");
});
