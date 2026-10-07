import { expect, test, type Locator } from "@playwright/test";
import { installPodcastTestAudio } from "./helpers/podcastTestAudio";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillJson,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";
import {
  fulfillPlayerCore,
  fulfillIdleInteractionRoute,
  fulfillActivityReceipt,
} from "./helpers/interactionLocalData";

const episodeId = "9310";
const activeIndex = 8;
const positionSeconds = activeIndex * 10 + 2;
const sentences = [
  "A longer transcript sentence keeps the listener focused on the current playing line while the words wrap across the available space.",
  "The next sentence stays in the same row, with its own words and punctuation.",
];
const blocks = Array.from({ length: 18 }, (_, index) => ({
  type: "audio_segment",
  text: sentences.join(" "),
  sentences,
  start_time: index * 10,
  end_time: (index + 1) * 10,
}));

async function expectStableFrames(target: Locator, action: string) {
  const frames = await target.evaluate(async (button, index) => {
    const selector = `[data-audio-segment-index="${index}"]`;
    const originalRow = document.querySelector<HTMLElement>(selector);
    const originalWords = Array.from(
      originalRow?.querySelectorAll("[data-word]") ?? [],
    );
    const sample = () => {
      const currentRow = document.querySelector<HTMLElement>(selector);
      const bounds = currentRow?.getBoundingClientRect();
      const scroller = currentRow?.closest<HTMLElement>(
        '[data-virtuoso-scroller="true"]',
      );
      const words = Array.from(
        currentRow?.querySelectorAll("[data-word]") ?? [],
      );
      return {
        height: bounds?.height ?? 0,
        top: bounds?.top ?? 0,
        scrollTop: scroller?.scrollTop ?? 0,
        scrollHeight: scroller?.scrollHeight ?? 0,
        opacity: currentRow ? getComputedStyle(currentRow).opacity : "0",
        sameNodes:
          currentRow === originalRow &&
          words.length > 0 &&
          words.length === originalWords.length &&
          words.every((word, i) => word === originalWords[i]),
      };
    };
    const samples = [sample()];
    (button as HTMLElement).click();
    for (let frame = 0; frame < 24; frame++) {
      await new Promise<void>((resolve) =>
        requestAnimationFrame(() => resolve()),
      );
      samples.push(sample());
    }
    return samples;
  }, activeIndex);

  for (const metric of [
    "height",
    "top",
    "scrollTop",
    "scrollHeight",
  ] as const) {
    const values = frames.map((frame) => frame[metric]);
    expect
      .soft(
        Math.max(...values) - Math.min(...values),
        `${action} ${metric}: ${JSON.stringify(values)}`,
      )
      .toBeLessThanOrEqual(1);
  }
  expect
    .soft(
      frames.every(
        (frame) => frame.height > 0 && frame.opacity === "1" && frame.sameNodes,
      ),
      `${action} keeps the playing row and its words mounted and opaque`,
    )
    .toBe(true);
}

for (const { width, theme } of [
  { width: 1280, theme: "light" },
  { width: 390, theme: "light" },
  { width: 1280, theme: "dark" },
  { width: 390, theme: "dark" },
] as const) {
  test(`Show/Mask preserves playing-row geometry on every frame at ${width}px in ${theme}`, async ({
    page,
  }, testInfo) => {
    await page.setViewportSize({ width, height: 844 });
    await page.emulateMedia({ colorScheme: theme });
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await installAuthenticatedSession(page);
    await installPodcastTestAudio(page);
    await installStrictApiMock(
      page,
      "transcript visibility",
      async (route, url) => {
        if (url.pathname === `/api/content/player/podcast/${episodeId}`) {
          await fulfillPlayerCore(route, {
            id: `podcast:${episodeId}`,
            source_type: "podcast",
            title: "Transcript visibility fixture",
            audio_url: `/api/podcast/episode/${episodeId}/audio`,
            blocks,
            metadata: {
              episode_id: Number(episodeId),
              transcript_revision: "legacy",
              feed_id: 17,
              feed_title: "Transcript fixture",
              duration_seconds: 180,
              position_seconds: positionSeconds,
              is_finished: false,
            },
          });
          return true;
        }
        if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
        if (await fulfillNavBootstrapRoute(route, url)) return true;
        switch (url.pathname) {
          case "/api/podcast/episodes/batch":
            await fulfillJson(route, [
              {
                episode: {
                  id: Number(episodeId),
                  title: "Transcript visibility fixture",
                  guid: "transcript-fixture",
                  transcript_status: "completed",
                  audio_url: `/api/podcast/episode/${episodeId}/audio`,
                  duration_seconds: 180,
                },
                feed: { id: 17, title: "Transcript fixture" },
              },
            ]);
            return true;
          case "/api/podcast/transcription-jobs/batch":
            expect(route.request().method()).toBe("POST");
            expect(await readJsonBody(route)).toEqual({
              episode_ids: [Number(episodeId)],
            });
            await fulfillJson(route, {
              jobs: {},
              transcripts: {
                [episodeId]: { revision: "legacy", available: true },
              },
            });
            return true;
          case `/api/podcast/episode/${episodeId}/audio`:
            await route.fulfill({
              status: 204,
              contentType: "audio/mpeg",
              body: "",
            });
            return true;
          case `/api/podcast/episode/${episodeId}/position`:
            await fulfillJson(route, {
              position_seconds: positionSeconds,
              progress_percent: 34,
              is_finished: false,
            });
            return true;
          case `/api/study-basket/podcast/${episodeId}`:
            await fulfillJson(route, {
              lookup_items: [],
              bookmarked_sentences: [],
              unclear_marks: [],
            });
            return true;
          case `/api/podcast-review/episodes/${episodeId}/evidence`:
            await fulfillJson(route, []);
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
          case "/api/podcast/session/start-v2":
            await fulfillJson(route, {
              session_id: 931000,
              session_token: "transcript-test-token",
              tracking_version: 2,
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
          case "/api/podcast/current-list/context":
            expect(route.request().method()).toBe("POST");
            await fulfillJson(route, { status: "ok" });
            return true;
          case "/api/podcast/session/local-activity":
          case "/api/content/activity":
            await fulfillActivityReceipt(route);
            return true;
          case "/api/sentence-study/prefetch-collocations":
          case `/api/podcast/episode/${episodeId}/position/sync`:
            await fulfillJson(route, { ok: true });
            return true;
          default:
            return fulfillIdleInteractionRoute(route, url);
        }
      },
    );
    await page.goto(`/player/podcast/${episodeId}?autoplay=1&resume=1`);
    await expect(
      page.getByRole("heading", { name: "Transcript visibility fixture" }),
    ).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
    const row = page.locator(`[data-audio-segment-index="${activeIndex}"]`);
    await expect(row).toHaveAttribute("data-audio-segment-active", "true");
    await page.evaluate(() => document.fonts.ready);
    // Let initial virtual-list measurement and resume centering finish. Toggling
    // below is sampled from the click itself, not only after it has settled.
    await page.waitForTimeout(700);

    const timestamp = row.locator("[data-audio-segment-time]");
    for (const browsing of [false, true]) {
      if (browsing) {
        await page
          .locator('[data-virtuoso-scroller="true"]')
          .evaluate((scroller) => {
            scroller.scrollTop += 80;
          });
        await page.waitForTimeout(100);
      }
      for (const action of ["Show", "Mask"]) {
        await expectStableFrames(
          page.getByRole("button", {
            name: `${action} transcript`,
            exact: true,
          }),
          action,
        );
        const shown = action === "Show";
        await expect(row).toHaveAttribute(
          "data-audio-segment-visible",
          shown ? "true" : "false",
        );
        await expect(timestamp).toHaveCSS(
          "filter",
          shown ? "none" : "blur(3px)",
        );
        await expect(row.locator("[data-audio-segment-text]")).toHaveCSS(
          "filter",
          shown ? "none" : "blur(3px)",
        );
        await expect(
          row.locator("[data-audio-segment-playback-indicator]"),
        ).toHaveCSS("visibility", shown ? "visible" : "hidden");
        if (!browsing) {
          const path = testInfo.outputPath(`${action}-${theme}-${width}.png`);
          await page.screenshot({ path });
          await testInfo.attach(`${action}-${theme}-${width}`, {
            path,
            contentType: "image/png",
          });
        }
      }
      await expectStableFrames(row, "temporary peek");
      await expect(row).toHaveAttribute("data-audio-segment-visible", "true");
      // Manual peeks reveal both text and timestamp; only replay-context reveals
      // keep timestamps masked. Mask still preserves the playback indicator slot.
      await expect(timestamp).toHaveCSS("filter", "none");
      await expect(timestamp).not.toHaveAttribute("aria-hidden");
      await expect(
        row.locator("[data-audio-segment-playback-indicator]"),
      ).toHaveCSS("visibility", "hidden");
    }

    for (const name of [/^Mark unclear/, /^Pause audio$/, /^Play audio$/]) {
      const button = page.getByRole("button", { name });
      const contrast = await button.evaluate((element) => {
        const luminance = (color: string) => {
          const values = (color.match(/[\d.]+/g) || [])
            .slice(0, 3)
            .map((channel) => {
              const value = Number(channel) / 255;
              return value <= 0.04045
                ? value / 12.92
                : ((value + 0.055) / 1.055) ** 2.4;
            });
          return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
        };
        const foreground = luminance(
          getComputedStyle(element.querySelector("svg") ?? element).color,
        );
        const background = luminance(getComputedStyle(element).backgroundColor);
        return (
          (Math.max(foreground, background) + 0.05) /
          (Math.min(foreground, background) + 0.05)
        );
      });
      expect(
        contrast,
        `${name} icon contrast in ${theme}`,
      ).toBeGreaterThanOrEqual(3);
      if (name.source === "^Pause audio$") await button.click();
    }
    expect(pageErrors).toEqual([]);
  });
}
