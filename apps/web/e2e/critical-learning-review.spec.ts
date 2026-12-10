import { expect, test, type Page } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillJson,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";
import {
  learningProtocol,
  fulfillPlayerCore,
} from "./helpers/interactionLocalData";

async function mockPodcastReviewDetailApis(page: Page) {
  const sessionStarts: Array<Record<string, unknown>> = [];
  const progressWrites: Array<Record<string, unknown>> = [];
  const completions: Array<Record<string, unknown>> = [];

  await installAuthenticatedSession(page);
  await page.addInitScript(() => {
    Object.defineProperty(HTMLMediaElement.prototype, "play", {
      configurable: true,
      writable: true,
      value: async function play() {
        this.dispatchEvent(new Event("loadedmetadata"));
        this.dispatchEvent(new Event("canplay"));
        this.dispatchEvent(new Event("play"));
        this.dispatchEvent(new Event("playing"));
      },
    });
    Object.defineProperty(HTMLMediaElement.prototype, "pause", {
      configurable: true,
      writable: true,
      value: function pause() {
        this.dispatchEvent(new Event("pause"));
      },
    });

    class FakeAudioNode {
      connect() {
        return this;
      }
      start() {}
      stop() {}
    }
    class FakeGainNode extends FakeAudioNode {
      gain = {
        setValueAtTime() {},
        exponentialRampToValueAtTime() {},
      };
    }
    class FakeOscillatorNode extends FakeAudioNode {
      type = "triangle";
      frequency = {
        setValueAtTime() {},
      };
    }
    class FakeAudioContext {
      currentTime = 0;
      destination = {};
      createOscillator() {
        return new FakeOscillatorNode();
      }
      createGain() {
        return new FakeGainNode();
      }
      async close() {}
    }

    Object.defineProperty(window, "AudioContext", {
      configurable: true,
      writable: true,
      value: FakeAudioContext,
    });
  });

  const reviewItem = {
    id: 93001,
    title: "Podcast Review Episode",
    subtitle: "Detail review feed",
    content_scope_id: "9301",
    metadata: {
      episode_id: 9301,
      source_title: "Detail review feed",
    },
  };
  const reviewSignals = [
    {
      id: 93011,
      signal_key: "signal-one",
      sentence_text: "The speaker used context to resolve a subtle phrase.",
      sentence_index: 0,
      review_fail_count: 1,
      start_time_seconds: 0,
      end_time_seconds: 4,
    },
    {
      id: 93012,
      signal_key: "signal-two",
      sentence_text:
        "A follow up sentence checks whether the meaning is clear.",
      sentence_index: 1,
      review_fail_count: 0,
      start_time_seconds: 4,
      end_time_seconds: 8,
    },
  ];

  const protocol = learningProtocol([
    {
      domain: "podcast",
      target: "93001",
      data: {
        eligible: true,
        item: reviewItem,
        signals: reviewSignals,
        session_id: null,
        progress_state: null,
      },
      commands: ["podcast.start", "podcast.progress", "podcast.complete"],
      onEvidence: ({ command }) => {
        if (command.type === "podcast.start") {
          sessionStarts.push(command);
          return { session_id: 94001 };
        }
        if (command.type === "podcast.progress")
          progressWrites.push({ progress_state: command.value });
        if (command.type === "podcast.complete") {
          completions.push(command);
          return { signal_count: 1 };
        }
      },
    },
  ]);
  await installStrictApiMock(
    page,
    "critical podcast review detail",
    async (route, url) => {
      if (await protocol.handler(route, url)) return true;
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;

      switch (url.pathname) {
        case "/api/content-review/items/93001":
          await fulfillJson(route, reviewItem);
          return true;
        case "/api/content-review/items/93001/signals":
          await fulfillJson(route, reviewSignals);
          return true;
        case "/api/content/player/podcast/9301":
          await fulfillPlayerCore(route, {
            id: "podcast:9301",
            source_type: "podcast",
            title: "Podcast Review Episode",
            audio_url: "/api/podcast/episode/9301/audio",
            metadata: { episode_id: 9301, transcript_revision: "legacy" },
            blocks: reviewSignals.map((signal) => ({
              type: "audio_segment",
              text: signal.sentence_text,
              sentences: [signal.sentence_text],
              start_time: signal.start_time_seconds,
              end_time: signal.end_time_seconds,
            })),
          });
          return true;
        case "/api/podcast/episodes/batch":
          await fulfillJson(route, [
            {
              episode: {
                id: 9301,
                title: "Podcast Review Episode",
                guid: "review-9301",
                audio_url: "/api/podcast/episode/9301/audio",
                duration_seconds: 8,
              },
              feed: { id: 1, title: "Review feed" },
            },
          ]);
          return true;
        case "/api/podcast/transcription-jobs/batch":
          await fulfillJson(route, {
            jobs: {},
            transcripts: { 9301: { revision: "legacy", available: true } },
          });
          return true;
        case "/api/podcast/episode/9301/playback-token":
          await fulfillJson(route, { media_token: null });
          return true;
        case "/api/podcast/episode/9301/audio":
        case "/api/podcast/episode/9301/download":
          await route.fulfill({
            status: 204,
            contentType: "audio/mpeg",
            body: "",
          });
          return true;
        // Live session/start/progress/complete endpoints are retired here.
        // The real local owner commits commands, then replays exact receipts.
        case "/api/review-workspace/sources":
        case "/api/review-workspace/units":
          expect(route.request().method()).toBe("GET");
          expect(["reading", "podcast"]).toContain(
            url.searchParams.get("category"),
          );
          await fulfillJson(route, {
            items: [],
            total_count: 0,
            entry_count: 0,
            eligible_task_count: 0,
            next_cursor: null,
            version: `empty-${url.searchParams.get("category")}`,
            complete: true,
            initials: {},
          });
          return true;
        case "/api/content-review/podcast/queue":
          await fulfillJson(route, { due_count: 0, total_count: 0, items: [] });
          return true;
        case "/api/podcast-review/inventory":
          await fulfillJson(route, {
            due_count: 0,
            new_count: 0,
            pending_sync_count: 0,
            upload_failed_count: 0,
            next_due_at: null,
            first_due_clip: null,
            first_new_clip: null,
          });
          return true;
        default:
          return false;
      }
    },
  );

  return { completions, progressWrites, sessionStarts, protocol };
}

test("podcast review detail starts a session, saves progress, and completes", async ({
  page,
}) => {
  const { completions, progressWrites, sessionStarts, protocol } =
    await mockPodcastReviewDetailApis(page);

  await page.goto("/review/podcast/93001");

  await expect(
    page.getByRole("heading", { name: "Podcast Review Episode" }),
  ).toBeVisible();
  await expect(page.getByText("1 / 2")).toBeVisible();
  await expect(page.getByRole("tablist")).toHaveCount(0);
  await expect.poll(() => sessionStarts).toEqual([{ type: "podcast.start" }]);

  await page.getByRole("button", { name: "Still unclear" }).click();
  await page.getByRole("button", { name: "Still unclear" }).click();
  await expect(page.getByText(/The speaker used context/)).toBeVisible();
  await expect
    .poll(() =>
      progressWrites.some((write) => {
        const state = write.progress_state as
          Record<string, unknown> | undefined;
        const failCounts = state?.session_fail_counts as
          Record<string, unknown> | undefined;
        return failCounts?.["signal-one"] === 2;
      }),
    )
    .toBe(true);

  await page.getByRole("button", { name: "Got it, next" }).click();
  await expect(page.getByText("2 / 2")).toBeVisible();
  await page.getByRole("button", { name: "Got it, next" }).click();

  await expect(
    page.getByRole("heading", {
      name: "Review complete. Ready to schedule the next revisit.",
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Complete Review" }).click();

  await expect.poll(() => completions).toHaveLength(1);
  expect(completions[0]).toMatchObject({
    type: "podcast.complete",
    session: protocol.events.find(
      (event) => event.command.type === "podcast.start",
    )?.operation_id,
    signals: [expect.objectContaining({ sentence_index: 0 })],
    result_summary: {
      high_difficulty_count: 1,
      reviewed_sentence_count: 2,
    },
  });
  await expect(page).toHaveURL(/\/review\?tab=podcast/);
  await expect(
    page.getByRole("tab", { name: "Podcasts", exact: true, selected: true }),
  ).toBeVisible();
});
