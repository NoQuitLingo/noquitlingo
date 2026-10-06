import { expect, test } from "@playwright/test";
import { installPodcastTestAudio } from "./helpers/podcastTestAudio";
import {
  retainedPlayerHeaders,
  readRetainedContent,
  readCommittedLocalData,
} from "./helpers/retainedContent";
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
  const item = {
    id: 42,
    user_id: "e2e-user",
    review_type: "podcast_episode",
    source_type: "podcast",
    content_scope_id: "podcast:7",
    title: "Cached review",
    status: "active",
    current_stage: 1,
    next_due_at: "2026-09-08T00:00:00Z",
    created_at: "2026-09-08T00:00:00Z",
    updated_at: "2026-09-08T00:00:00Z",
    metadata: { episode_id: 7 },
  };
  const signals = [
    {
      id: 7,
      review_item_id: 42,
      user_id: "e2e-user",
      signal_type: "podcast_unclear_sentence",
      signal_key: "signal-7",
      sentence_text: "Review this sentence.",
      sentence_index: 1,
      mark_count: 1,
      review_fail_count: 0,
      start_time_seconds: 5,
      end_time_seconds: 10,
      metadata: {},
    },
  ];
  const progressState = {
    review_type: "podcast_episode",
    active_signal_key: "signal-7",
    context_visible_signal_keys: ["signal-7"],
    completed_signal_keys: [],
    revealed_signal_keys: [],
    session_fail_counts: {},
    review_complete: false,
  };
  let sessionEvidence = 0;
  await installStrictApiMock(page, "review cache", async (route, url) => {
    if (url.pathname === "/api/content/player/podcast/7") {
      calls.push({ phase, lane: "core" });
      if (phase === "held") await barrier;
      await route.fulfill({
        headers: retainedPlayerHeaders(
          "podcast:7",
          (phase === "warm" ? "a" : "b").repeat(64),
        ),
        json: {
          id: "podcast:7",
          source_type: "podcast",
          title: "Cached review",
          metadata: {
            transcript_revision: (phase === "warm" ? "a" : "b").repeat(64),
            local_content_revision: (phase === "warm" ? "a" : "b").repeat(64),
          },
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
          transcripts: {
            7: {
              revision: (phase === "warm" ? "a" : "b").repeat(64),
              available: true,
            },
          },
        },
      });
      return true;
    }
    if (url.pathname === "/api/learning/local/prepare/podcast/42") {
      expect(route.request().method()).toBe("GET");
      calls.push({ phase, lane: "session" });
      if (phase === "held") await barrier;
      await route.fulfill({
        json: {
          protocol_version: 1,
          domain: "podcast",
          target: "42",
          basis: `sha256:${"c".repeat(64)}`,
          content_revision: `sha256:${"d".repeat(64)}`,
          data: {
            item,
            signals,
            session_id: 12,
            progress_state: progressState,
            eligible: true,
          },
        },
      });
      return true;
    }
    if (url.pathname === "/api/learning/local/evidence") {
      expect(route.request().method()).toBe("POST");
      const body = route.request().postDataJSON();
      expect(body).toMatchObject({
        protocol_version: 1,
        domain: "podcast",
        target: "42",
        content_revision: `sha256:${"d".repeat(64)}`,
      });
      expect(["podcast.start", "podcast.progress"]).toContain(
        body.command.type,
      );
      if (body.command.type === "podcast.start") sessionEvidence++;
      await route.fulfill({
        json: {
          protocol_version: 1,
          operation_id: body.operation_id,
          domain: "podcast",
          target: "42",
          content_revision: `sha256:${"d".repeat(64)}`,
          command_type: body.command.type,
          basis: `sha256:${"c".repeat(64)}`,
          result: {
            review_session_id: 12,
            item,
            progress_state: progressState,
            resumed: true,
          },
        },
      });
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
  await expect
    .poll(async () => (await readRetainedContent(page, "player-core")).length)
    .toBe(1);
  await expect.poll(() => sessionEvidence).toBe(1);
  await page.clock.fastForward(3_600_001);
  // A received HTTP command is not its durable ACK. Do not race restart against
  // a pending local head, which correctly owns its frozen preparation basis.
  await expect
    .poll(
      async () =>
        (await readCommittedLocalData(page)).records.find(
          (row) =>
            row.collection === "review-items" &&
            row.value.snapshot?.domain === "podcast" &&
            row.value.snapshot?.target === "42",
        )?.value,
    )
    .toMatchObject({
      head: null,
      sessionRef: expect.any(String),
      acceptedBasis: `sha256:${"c".repeat(64)}`,
    });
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
  // Restart resumes the committed, revision-bound local session. It never creates
  // another server session merely because the transcript refreshes.
  expect(sessionEvidence).toBe(1);
  expect(
    calls.filter((call) => call.phase === "updated" && call.lane === "session"),
  ).toHaveLength(0);
});
