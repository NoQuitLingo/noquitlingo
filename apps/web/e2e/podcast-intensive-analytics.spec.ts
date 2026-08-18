import { expect, test, type Page } from "@playwright/test";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillDictionaryRoute,
  fulfillJson,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";

const podcastEpisodeId = "9307";
const podcastSegments = [
  {
    type: "audio_segment",
    text: "Analytics tracking begins with a clear opening sentence.",
    sentences: ["Analytics tracking begins with a clear opening sentence."],
    start_time: 0,
    end_time: 4,
  },
  {
    type: "audio_segment",
    text: "Listeners can rewind when this phrase feels difficult.",
    sentences: ["Listeners can rewind when this phrase feels difficult."],
    start_time: 4,
    end_time: 9,
  },
  {
    type: "audio_segment",
    text: "The final sentence gives the fixture a stable ending.",
    sentences: ["The final sentence gives the fixture a stable ending."],
    start_time: 9,
    end_time: 14,
  },
];

type AnalyticsBatchBody = {
  events?: Array<{
    event_name?: string;
    module?: string;
    action?: string;
    source_type?: string;
    content_id?: string;
    session_id?: string;
    position_seconds?: number;
    attributes?: Record<string, unknown>;
  }>;
};

async function installPodcastTestAudio(page: Page) {
  await page.addInitScript(() => {
    class FakeAudio extends EventTarget {
      preload = "";
      duration = 180;
      playbackRate = 1;
      paused = true;
      ended = false;
      privateSrc = "";
      privateCurrentTime = 0;

      constructor(src?: string) {
        super();
        if (src) this.src = src;
      }

      get src() {
        return this.privateSrc;
      }

      set src(value: string) {
        this.privateSrc = value;
        this.paused = true;
        this.ended = false;
        window.setTimeout(() => {
          this.dispatchEvent(new Event("loadedmetadata"));
          this.dispatchEvent(new Event("canplay"));
        }, 0);
      }

      get currentTime() {
        return this.privateCurrentTime;
      }

      set currentTime(value: number) {
        this.privateCurrentTime = Math.max(0, Number(value) || 0);
        this.dispatchEvent(new Event("timeupdate"));
      }

      async play() {
        this.paused = false;
        this.dispatchEvent(new Event("play"));
        this.dispatchEvent(new Event("playing"));
      }

      pause() {
        if (this.paused) return;
        this.paused = true;
        this.dispatchEvent(new Event("pause"));
      }

      load() {
        this.dispatchEvent(new Event("loadedmetadata"));
        this.dispatchEvent(new Event("canplay"));
      }
    }

    Object.defineProperty(window, "Audio", {
      configurable: true,
      writable: true,
      value: FakeAudio,
    });
  });
}

test("podcast intensive interactions emit normalized analytics events", async ({
  page,
}) => {
  test.setTimeout(35_000);
  const analyticsBatches: AnalyticsBatchBody[] = [];
  const pronunciationRequests: Array<{ text?: string }> = [];
  let sessionStartCount = 0;

  await installAuthenticatedSession(page);
  await installPodcastTestAudio(page);
  await installStrictApiMock(
    page,
    "podcast intensive analytics",
    async (route, url) => {
      if (url.pathname === "/api/analytics/events/batch") {
        analyticsBatches.push(await readJsonBody<AnalyticsBatchBody>(route));
        await fulfillJson(route, {
          accepted: 1,
          deduped: 0,
          rejected: 0,
          errors: [],
        });
        return true;
      }

      if (url.pathname === "/api/speech-synthesis") {
        pronunciationRequests.push(
          await readJsonBody<{ text?: string }>(route),
        );
        await route.fulfill({
          status: 200,
          contentType: "audio/mpeg",
          body: "",
        });
        return true;
      }

      if (
        url.pathname === "/api/settings/preferences" &&
        route.request().method() === "GET"
      ) {
        await fulfillJson(route, {
          revision: 1,
          preferences: { autoPronounce: true },
          field_updated_at: {},
          updated_at: null,
        });
        return true;
      }

      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      if (await fulfillNavBootstrapRoute(route, url)) return true;
      if (await fulfillDictionaryRoute(route, url)) return true;

      switch (url.pathname) {
        case `/api/content/player/podcast/${podcastEpisodeId}`:
          await fulfillJson(route, {
            id: podcastEpisodeId,
            source_type: "podcast",
            title: "Analytics Podcast Episode",
            audio_url: `/api/podcast/episode/${podcastEpisodeId}/audio`,
            blocks: podcastSegments,
            metadata: {
              episode_id: Number(podcastEpisodeId),
              feed_id: 17,
              feed_title: "Analytics Feed",
              duration_seconds: 14,
              position_seconds: 6,
              is_finished: false,
            },
          });
          return true;
        case `/api/podcast/episode/${podcastEpisodeId}/audio`:
          await route.fulfill({
            status: 204,
            contentType: "audio/mpeg",
            body: "",
          });
          return true;
        case `/api/podcast/episode/${podcastEpisodeId}/position`:
          await fulfillJson(route, {
            position_seconds: 6,
            progress_percent: 42,
            is_finished: false,
          });
          return true;
        case `/api/study-basket/podcast/${podcastEpisodeId}`:
          if (route.request().method() === "GET") {
            await fulfillJson(route, {
              lookup_items: [],
              bookmarked_sentences: [],
              unclear_marks: [],
            });
            return true;
          }
          await fulfillJson(route, {});
          return true;
        case "/api/sentence-study/detect-collocations-batch": {
          const body = await readJsonBody<{ sentences?: string[] }>(route);
          await fulfillJson(route, {
            results: Object.fromEntries(
              (body.sentences || []).map((sentence) => [sentence, []]),
            ),
          });
          return true;
        }
        case "/api/sentence-study/prefetch-collocations":
        case "/api/content/activity":
          await fulfillJson(route, {});
          return true;
        case "/api/podcast/session/start-v2":
          sessionStartCount += 1;
          await fulfillJson(route, {
            session_id: 930700,
            session_token: "podcast-intensive-token",
            tracking_version: 2,
            started_at: "2026-07-07T00:00:00.000Z",
          });
          return true;
        case "/api/podcast/session/ingest-v2":
        case "/api/podcast/session/end-v2":
          await fulfillJson(route, {
            accepted: true,
            applied_delta_seconds: 0,
            server_total_active_seconds: 0,
            last_seq: 1,
          });
          return true;
        case `/api/podcast/episode/${podcastEpisodeId}/position/sync`:
          await fulfillJson(route, { ok: true });
          return true;
        default:
          return false;
      }
    },
  );

  await page.goto(`/player/podcast/${podcastEpisodeId}?autoplay=1&resume=1`);
  await expect(
    page.getByRole("heading", { name: "Analytics Podcast Episode" }),
  ).toBeVisible();
  await expect.poll(() => sessionStartCount).toBeGreaterThan(0);

  await page.getByRole("button", { name: "Intensive" }).click();
  const firstTranscriptWord = page
    .locator('[data-audio-segment-index="0"] span[data-word]')
    .first();
  await expect(firstTranscriptWord).toBeVisible();
  const activeTranscriptWord = page
    .locator('[data-audio-segment-active="true"] span[data-word]')
    .first();
  await expect(activeTranscriptWord).toBeVisible();
  await page.evaluate(() => {
    document.addEventListener(
      "transitionrun",
      (event) => {
        if (
          event instanceof TransitionEvent &&
          event.propertyName.startsWith("outline") &&
          event.target instanceof HTMLElement &&
          event.target.matches("[data-word-inspector]")
        ) {
          document.documentElement.dataset.wordInspectorOutlineTransition =
            event.propertyName;
        }
      },
      true,
    );
  });

  const clickedWord = (await activeTranscriptWord.textContent())
    ?.trim()
    .toLowerCase();
  expect(clickedWord).toBeTruthy();
  await activeTranscriptWord.click();
  await expect
    .poll(() => pronunciationRequests.map((request) => request.text))
    .toContain(clickedWord);
  const wordInspector = page.locator("[data-word-inspector]");
  await expect(wordInspector).toBeVisible();
  await expect(wordInspector.locator("..").locator("..")).not.toHaveClass(
    /(?:^|\s)md:w-96(?:\s|$)/,
  );
  await expect(wordInspector).toBeFocused();
  await wordInspector.blur();
  await wordInspector.focus();
  await page.waitForTimeout(50);
  await expect(page.locator("html")).not.toHaveAttribute(
    "data-word-inspector-outline-transition",
  );
  await page.keyboard.press("Escape");
  await expect(wordInspector).toBeHidden();

  const activeTranscriptSegment = page.locator(
    '[data-audio-segment-active="true"]',
  );
  const bookmarkButton = activeTranscriptSegment.getByRole("button", {
    name: "Bookmark sentence (B)",
  });
  await expect(bookmarkButton).toHaveAttribute("title", "Save (B)");
  await bookmarkButton.hover();
  await page.keyboard.press("b");
  await expect(
    activeTranscriptSegment.getByRole("button", {
      name: "Remove bookmark (B)",
    }),
  ).toHaveAttribute("aria-pressed", "true");

  const playerControls = page.locator("[data-audio-player-controls]");
  await expect(
    playerControls.getByText("Loop: Off", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("l");
  await expect(
    playerControls.getByText("Loop: Line", { exact: true }),
  ).toBeVisible();
  await expect(playerControls.getByText("1x", { exact: true })).toBeVisible();
  await page.keyboard.press("Shift+Equal");
  await expect(
    playerControls.getByText("1.25x", { exact: true }),
  ).toBeVisible();
  await page.keyboard.press("-");
  await expect(playerControls.getByText("1x", { exact: true })).toBeVisible();

  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowLeft");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Space");
  await expect(firstTranscriptWord).toBeVisible();
  await page.keyboard.press("Control+Enter");
  await expect(page.getByText(/Quick Jump/).first()).toBeVisible();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "Focus" }).click();
  await page.keyboard.press("m");

  await expect
    .poll(
      () =>
        analyticsBatches
          .flatMap((batch) => batch.events || [])
          .filter((event) => event.event_name === "podcast_intensive_control")
          .map((event) => event.action),
      { timeout: 12_000 },
    )
    .toEqual(
      expect.arrayContaining([
        "seek_backward",
        "save_sentence",
        "sentence_prev",
        "pause",
        "quick_jump_lookup",
        "mark_unclear",
      ]),
    );

  const controlEvents = analyticsBatches
    .flatMap((batch) => batch.events || [])
    .filter((event) => event.event_name === "podcast_intensive_control");
  const seekEvent = controlEvents.find(
    (event) => event.action === "seek_backward",
  );
  const quickJumpEvent = controlEvents.find(
    (event) => event.action === "quick_jump_lookup",
  );
  const saveSentenceEvent = controlEvents.find(
    (event) => event.action === "save_sentence",
  );

  expect(seekEvent).toMatchObject({
    module: "podcast",
    source_type: "podcast",
    content_id: podcastEpisodeId,
    session_id: "930700",
    attributes: expect.objectContaining({
      input_method: "keyboard",
      key: "ArrowLeft",
      repeat_count: 2,
    }),
  });
  expect(Number.isFinite(seekEvent?.position_seconds)).toBe(true);
  expect(quickJumpEvent?.attributes).toEqual(
    expect.objectContaining({
      input_method: "keyboard",
      key: "Enter",
      term: "analytics",
    }),
  );
  expect(saveSentenceEvent?.attributes).toEqual(
    expect.objectContaining({
      input_method: "keyboard",
      key: "b",
      bookmark_action: "add",
    }),
  );
});
