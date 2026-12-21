import { expect, test, type Page } from "@playwright/test";
import { installPodcastTestAudio } from "./helpers/podcastTestAudio";
import {
  retainedPlayerHeaders,
  readRetainedContent,
} from "./helpers/retainedContent";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";
import {
  cacheRouteReady,
  readPersistedClientCacheEntries,
  reloadWithControlledCacheRestoration,
} from "./helpers/clientCache";

async function readPersistedTranscriptRevisions(page: Page) {
  return (await readPersistedClientCacheEntries(page))
    .filter(
      (entry) =>
        entry.domain === "player-core" && entry.retention?.kind === "revision",
    )
    .map((entry) => ({
      key: entry.key,
      revision: JSON.parse(entry.payload).metadata?.transcript_revision,
    }));
}

const playerKey = JSON.stringify([
  "player-core",
  "player-core-v1",
  "podcast:7",
  { track: 0 },
]);

for (const expired of [false, true]) {
  test(`player subtitles survive reload (${expired ? "expired" : "fresh"}) and discover published revisions before live denial retires them`, async ({
    page,
  }) => {
    await page.clock.install();
    await installAuthenticatedSession(page);
    // Age the one-hour content entry without simultaneously expiring fixture auth.
    await page.addInitScript(() =>
      window.localStorage.setItem(
        "token_expiry",
        String(Date.now() + 6 * 3_600_000),
      ),
    );
    await installPodcastTestAudio(page);
    let phase: "warm" | "held" | "updated" | "same" | "denied" = "warm";
    let release!: () => void;
    const barrier = new Promise<void>((done) => {
      release = done;
    });
    const calls: Array<{ phase: string; lane: string; etag?: string }> = [];
    await installStrictApiMock(page, "player cache", async (route, url) => {
      const lane =
        url.pathname === "/api/content/player/podcast/7"
          ? "core"
          : url.pathname === "/api/podcast/episodes/batch"
            ? "playback"
            : url.pathname === "/api/podcast/episode/7/position"
              ? "position"
              : url.pathname === "/api/podcast/transcription-jobs/batch"
                ? "status"
                : null;
      if (lane) {
        calls.push({
          phase,
          lane,
          etag: route.request().headers()["if-none-match"],
        });
        if (phase === "held") await barrier;
        if (phase === "denied") {
          await route.fulfill({ status: 403, json: {} });
          return true;
        }
        const title =
          phase === "warm"
            ? "Cached player transcript"
            : "Updated player transcript";
        const audio = "/api/podcast/episode/7/audio?media_token=ephemeral";
        await route.fulfill({
          headers:
            lane === "core"
              ? retainedPlayerHeaders(
                  "podcast:7",
                  (phase === "warm" ? "a" : "b").repeat(64),
                )
              : {},
          json:
            lane === "core"
              ? {
                  id: "podcast:7",
                  source_type: "podcast",
                  title,
                  audio_url: audio,
                  blocks: [
                    {
                      type: "audio_segment",
                      text: "A cached transcript is ready to read.",
                      start_time: 0,
                      end_time: 10,
                    },
                  ],
                  metadata: {
                    episode_id: 7,
                    local_content_revision: (phase === "warm"
                      ? "a"
                      : "b"
                    ).repeat(64),
                    transcript_revision: (phase === "warm" ? "a" : "b").repeat(
                      64,
                    ),
                    feed_id: 2,
                    feed_title: "Fixture feed",
                    duration_seconds: 180,
                    position_seconds: 99,
                  },
                }
              : lane === "status"
                ? {
                    jobs: {},
                    transcripts: {
                      7: {
                        revision: (phase === "warm" ? "a" : "b").repeat(64),
                        available: true,
                      },
                    },
                  }
                : lane === "playback"
                  ? [
                      {
                        episode: {
                          id: 7,
                          title,
                          guid: "fixture-7",
                          audio_url: audio,
                          duration_seconds: 180,
                        },
                        feed: { id: 2, title: "Fixture feed" },
                      },
                    ]
                  : {
                      position_seconds: 0,
                      is_finished: false,
                      progress_percent: 0,
                    },
        });
        return true;
      }
      if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
      if (await fulfillNavBootstrapRoute(route, url)) return true;
      switch (url.pathname) {
        case "/api/podcast/episode/7/audio":
          await route.fulfill({
            status: 204,
            contentType: "audio/mpeg",
            body: "",
          });
          return true;
        case "/api/study-basket/podcast/7":
          await route.fulfill({
            json: {
              lookup_items: [],
              bookmarked_sentences: [],
              unclear_marks: [],
            },
          });
          return true;
        case "/api/podcast-review/episodes/7/evidence":
          await route.fulfill({ json: [] });
          return true;
        case "/api/sentence-study/detect-collocations-batch": {
          const body = await readJsonBody<{ sentences?: string[] }>(route);
          await route.fulfill({
            json: {
              results: Object.fromEntries(
                (body.sentences ?? []).map((sentence) => [sentence, []]),
              ),
            },
          });
          return true;
        }
        case "/api/podcast/session/start-v2":
          await route.fulfill({
            json: {
              session_id: 7,
              session_token: "fixture-token",
              tracking_version: 2,
            },
          });
          return true;
        case "/api/podcast/session/ingest-v2":
        case "/api/podcast/session/end-v2":
          await route.fulfill({
            json: {
              accepted: true,
              applied_delta_seconds: 0,
              server_total_active_seconds: 0,
              last_seq: 1,
            },
          });
          return true;
        case "/api/sentence-study/prefetch-collocations":
        case "/api/content/activity":
        case "/api/podcast/episode/7/position/sync":
          await route.fulfill({ json: { ok: true } });
          return true;
        default:
          return false;
      }
    });
    await page.goto("/player/podcast/7");
    await expect(
      page.getByRole("heading", {
        name: "Cached player transcript",
        exact: true,
      }),
    ).toBeVisible(cacheRouteReady);
    await expect(page.locator('[data-audio-segment-index="0"]')).toBeVisible();
    await expect
      .poll(() => calls.filter((call) => call.lane === "core").length)
      .toBe(1);
    await expect
      .poll(() => [...new Set(calls.map((call) => call.lane))].sort())
      .toEqual(["core", "playback", "position", "status"]);
    await expect
      .poll(() => readPersistedTranscriptRevisions(page))
      .toEqual([{ key: playerKey, revision: "a".repeat(64) }]);
    await expect
      .poll(async () => (await readRetainedContent(page, "player-core")).length)
      .toBe(1);
    const restartUrl = expired ? page.url() : undefined;
    if (expired) {
      // Age the saved row with the player closed. Otherwise the outgoing
      // audio preparation task can revalidate it before the restart.
      await page.goto("about:blank");
      await page.clock.fastForward(3_600_001);
    }
    phase = "held";
    try {
      await reloadWithControlledCacheRestoration(
        page,
        async () => ({
          saved: await page
            .getByRole("heading", {
              name: "Cached player transcript",
              exact: true,
            })
            .isVisible(),
          lanes: calls
            .filter((call) => call.phase === "held")
            .map((call) => call.lane)
            .sort(),
        }),
        {
          saved: true,
          lanes: expired
            ? ["core", "playback", "position", "status"]
            : ["playback", "position", "status"],
        },
        { restartUrl },
      );
      await expect
        .poll(() =>
          calls
            .filter((call) => call.phase === "held")
            .map((call) => call.lane)
            .sort(),
        )
        .toEqual(
          expired
            ? ["core", "playback", "position", "status"]
            : ["playback", "position", "status"],
        );
      await expect(
        page.getByRole("heading", {
          name: "Cached player transcript",
          exact: true,
        }),
      ).toBeVisible();
      await expect(
        page.locator('[data-audio-segment-index="0"]'),
      ).toContainText("A cached transcript is ready to read.");
      if (expired)
        expect(
          calls.find((call) => call.phase === "held" && call.lane === "core")
            ?.etag,
        ).toBe(`"${"a".repeat(64)}"`);
    } finally {
      phase = "updated";
      release();
    }
    await expect(
      page.getByRole("heading", {
        name: "Updated player transcript",
        exact: true,
      }),
    ).toBeVisible();
    expect(calls.filter((call) => call.lane === "core")).toHaveLength(2);
    // Publication is independent of optional persistence. Restart only after
    // the updated revision is durable, otherwise restoring the old row correctly
    // requests a third core read when the live status reports revision b.
    await expect
      .poll(() => readPersistedTranscriptRevisions(page))
      .toEqual([{ key: playerKey, revision: "b".repeat(64) }]);
    phase = "same";
    await reloadWithControlledCacheRestoration(
      page,
      async () => ({
        updated: await page
          .getByRole("heading", {
            name: "Updated player transcript",
            exact: true,
          })
          .isVisible(),
        statusReads: calls.filter(
          (call) => call.phase === "same" && call.lane === "status",
        ).length,
      }),
      { updated: true, statusReads: 1 },
    );
    await expect(
      page.getByRole("heading", {
        name: "Updated player transcript",
        exact: true,
      }),
    ).toBeVisible();
    await expect
      .poll(
        () =>
          calls.filter(
            (call) => call.phase === "same" && call.lane === "status",
          ).length,
      )
      .toBe(1);
    expect(calls.filter((call) => call.lane === "core")).toHaveLength(2);
    const header = page.locator("header");
    const episodeBack = header.getByRole("button", { name: "Back to episode" });
    await expect(episodeBack).toBeVisible();
    const backBounds = await episodeBack.boundingBox();
    phase = "denied";
    await reloadWithControlledCacheRestoration(
      page,
      () =>
        page
          .getByRole("button", { name: "Try again", exact: true })
          .isVisible(),
      true,
    );
    await expect(
      page.getByRole("button", { name: "Try again", exact: true }),
    ).toBeVisible();
    await expect(
      page.getByRole("heading", {
        name: "Updated player transcript",
        exact: true,
      }),
    ).toHaveCount(0);
    expect(
      calls.filter((call) => call.phase === "denied" && call.lane === "core"),
    ).toHaveLength(0);
    // Losing access must not move Back or switch to the audiobook header.
    const errorBack = header.getByRole("button", { name: "Go back" });
    await expect(errorBack).toBeVisible();
    expect(await errorBack.boundingBox()).toEqual(backBounds);
    const count = calls.length;
    await page.clock.fastForward(5_000);
    expect(calls).toHaveLength(count);
  });
}
