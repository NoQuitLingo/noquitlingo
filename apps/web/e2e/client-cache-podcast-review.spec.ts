import { expect, test } from "@playwright/test";
import { installPodcastTestAudio } from "./helpers/podcastTestAudio";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
} from "./helpers/apiMock";

test("review restores transcript context across reload before validation while sessions remain live", async ({
  page,
}) => {
  await page.clock.install();
  await installAuthenticatedSession(page);
  await page.addInitScript(() =>
    localStorage.setItem("token_expiry", String(Date.now() + 6 * 3_600_000)),
  );
  await installPodcastTestAudio(page);
  let phase = "warm";
  let release!: () => void;
  const barrier = new Promise<void>((done) => {
    release = done;
  });
  const calls: Array<{ phase: string; lane: string }> = [];
  await installStrictApiMock(page, "review cache", async (route, url) => {
    if (url.pathname === "/api/content/player/podcast/7") {
      calls.push({ phase, lane: "core" });
      if (phase === "held") await barrier;
      await route.fulfill({
        json: {
          id: "podcast:7",
          source_type: "podcast",
          title: "Cached review",
          metadata: { transcript_revision: "legacy" },
          blocks: [
            {
              type: "audio_segment",
              text:
                phase === "warm"
                  ? "Saved surrounding context."
                  : "Updated surrounding context.",
              start_time: 0,
              end_time: 5,
            },
            {
              type: "audio_segment",
              text: "Review this sentence.",
              start_time: 5,
              end_time: 10,
            },
          ],
        },
      });
      return true;
    }
    if (url.pathname === "/api/podcast/episodes/batch") {
      calls.push({ phase, lane: "playback" });
      if (phase === "held") await barrier;
      await route.fulfill({
        json: [
          {
            episode: {
              id: 7,
              title: "Cached review",
              guid: "review-7",
              audio_url: "/api/podcast/episode/7/audio",
              duration_seconds: 10,
            },
            feed: { id: 2, title: "Fixture feed" },
          },
        ],
      });
      return true;
    }
    if (url.pathname === "/api/podcast/transcription-jobs/batch") {
      await route.fulfill({
        json: {
          jobs: {},
          transcripts: { 7: { revision: "legacy", available: true } },
        },
      });
      return true;
    }
    if (url.pathname === "/api/content-review/items/42") {
      await route.fulfill({
        json: { id: 42, title: "Cached review", metadata: { episode_id: 7 } },
      });
      return true;
    }
    if (url.pathname === "/api/content-review/items/42/signals") {
      await route.fulfill({
        json: [
          {
            id: 7,
            signal_key: "signal-7",
            sentence_text: "Review this sentence.",
            sentence_index: 1,
            review_fail_count: 0,
            start_time_seconds: 5,
            end_time_seconds: 10,
          },
        ],
      });
      return true;
    }
    if (url.pathname === "/api/content-review/items/42/sessions") {
      calls.push({ phase, lane: "session" });
      await route.fulfill({
        json: {
          review_session_id: 12,
          progress_state: { context_visible_signal_keys: ["signal-7"] },
        },
      });
      return true;
    }
    if (url.pathname === "/api/content-review/items/42/sessions/12/progress") {
      await route.fulfill({ json: { ok: true } });
      return true;
    }
    if (url.pathname === "/api/podcast/episode/7/audio") {
      await route.fulfill({ status: 204, body: "" });
      return true;
    }
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    return fulfillNavBootstrapRoute(route, url);
  });
  await page.goto("/review/podcast/42");
  await expect(
    page.getByText("Saved surrounding context.", { exact: true }),
  ).toBeVisible();
  await page.clock.fastForward(3_600_001);
  phase = "held";
  try {
    await page.reload({ waitUntil: "domcontentloaded" });
    await expect
      .poll(() =>
        calls
          .filter((call) => call.phase === "held")
          .map((call) => call.lane)
          .sort(),
      )
      .toEqual(["core", "playback", "session"]);
    await expect(
      page.getByText("Saved surrounding context.", { exact: true }),
    ).toBeVisible();
  } finally {
    phase = "updated";
    release();
  }
  await expect(
    page.getByText("Updated surrounding context.", { exact: true }),
  ).toBeVisible();
  expect(calls.filter((call) => call.lane === "core")).toHaveLength(2);
  expect(
    calls.filter((call) => call.phase === "updated" && call.lane === "session"),
  ).toHaveLength(0);
});
