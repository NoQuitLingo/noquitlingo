import { expect, test, type Page } from "@playwright/test";
import { installPodcastTestAudio } from "./helpers/podcastTestAudio";
import {
  retainedPlayerHeaders,
  readCommittedLocalData,
} from "./helpers/retainedContent";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";
import {
  readPersistedClientCacheEntries,
  reloadWithControlledCacheRestoration,
} from "./helpers/clientCache";

async function readPersistedPlayerRevisions(page: Page) {
  return (await readPersistedClientCacheEntries(page))
    .filter(
      (row) =>
        row.domain === "player-core" && row.retention?.kind === "revision",
    )
    .map((row) => ({
      key: row.key,
      revision: JSON.parse(row.payload).metadata?.subtitle_revision,
    }));
}

const playerKey = JSON.stringify([
  "player-core",
  "player-core-v1",
  "audiobook:book",
  { track: 0 },
]);

test("casual audiobook restores subtitles before metadata/progress and refreshes a changed revision in place", async ({
  page,
}) => {
  await page.clock.install();
  await installAuthenticatedSession(page);
  await installPodcastTestAudio(page);
  let phase = "warm";
  let releaseStatus!: () => void, releaseCore!: () => void;
  const statusBarrier = new Promise<void>((done) => {
    releaseStatus = done;
  });
  const coreBarrier = new Promise<void>((done) => {
    releaseCore = done;
  });
  const calls: Array<{ phase: string; lane: string }> = [];
  const revision = () => (phase === "warm" ? "a" : "b").repeat(64);
  await installStrictApiMock(page, "audiobook cache", async (route, url) => {
    if (url.pathname === "/api/content/player/audiobook/book") {
      calls.push({ phase, lane: "core" });
      if (phase !== "warm") await coreBarrier;
      expect(route.request().method()).toBe("GET");
      expect(url.searchParams.get("core")).toBe("true");
      expect(url.searchParams.get("track")).toBe("0");
      await route.fulfill({
        headers: retainedPlayerHeaders("audiobook:book:0", revision()),
        json: {
          id: "audiobook:book:0",
          source_type: "audiobook",
          title: "Cached audiobook",
          audio_url: "/api/content/audiobook/book/audio?track=0",
          blocks: [
            {
              type: "audio_segment",
              text:
                phase === "warm"
                  ? "Saved words before the network."
                  : "Updated words after transcription.",
              start_time: 0,
              end_time: 10,
            },
          ],
          metadata: {
            subtitle_revision: revision(),
            local_content_revision: revision(),
            track_count: 1,
            tracks: [{ index: 0, title: "Chapter one" }],
          },
        },
      });
      return true;
    }
    if (url.pathname === "/api/content/audiobook/book/transcription") {
      calls.push({ phase, lane: "status" });
      if (phase === "held") await statusBarrier;
      await route.fulfill({
        json: {
          subtitle_revision: revision(),
          job: { id: "job", status: "completed" },
        },
      });
      return true;
    }
    if (url.pathname === "/api/content/audiobook/book/progress") {
      calls.push({ phase, lane: "progress" });
      if (phase === "held") await statusBarrier;
      await route.fulfill({
        json: {
          track_index: 0,
          position_seconds: 3,
          duration_seconds: 10,
          is_finished: false,
          last_mode: "casual",
        },
      });
      return true;
    }
    if (url.pathname === "/api/content/audiobook/book/audio") {
      await route.fulfill({ status: 204, body: "", contentType: "audio/mpeg" });
      return true;
    }
    if (url.pathname === "/api/sentence-study/detect-collocations-batch") {
      const body = await readJsonBody<{ sentences?: string[] }>(route);
      await route.fulfill({
        json: {
          results: Object.fromEntries(
            (body.sentences ?? []).map((text) => [text, []]),
          ),
        },
      });
      return true;
    }
    if (url.pathname === "/api/sentence-study/prefetch-collocations") {
      await route.fulfill({ json: {} });
      return true;
    }
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    return fulfillNavBootstrapRoute(route, url);
  });
  await page.goto("/player/audiobook/book?origin=remote");
  await expect(
    page.getByText("Saved words before the network.", { exact: true }),
  ).toBeVisible();
  // Visible text is not the content owner's optional persistence receipt.
  await expect
    .poll(() => readPersistedPlayerRevisions(page))
    .toEqual([{ key: playerKey, revision: "a".repeat(64) }]);
  await expect
    .poll(
      async () =>
        (await readCommittedLocalData(page)).records.find(
          (row) => row.id === "audio:active",
        )?.value,
    )
    .toMatchObject({
      sourceType: "audiobook",
      contentId: "book",
      trackIndex: 0,
    });
  phase = "held";
  try {
    await reloadWithControlledCacheRestoration(
      page,
      async () =>
        (await page
          .getByText("Saved words before the network.", { exact: true })
          .isVisible())
          ? [
              ...new Set(
                calls
                  .filter((call) => call.phase === "held")
                  .map((call) => call.lane),
              ),
            ].sort()
          : [],
      ["progress", "status"],
    );
    await expect
      .poll(() => {
        const heldLanes = calls
          .filter((call) => call.phase === "held")
          .map((call) => call.lane);
        return heldLanes.includes("progress") && heldLanes.includes("status");
      })
      .toBe(true);
    await expect(
      page.getByText("Saved words before the network.", { exact: true }),
    ).toBeVisible();
    expect(calls.filter((call) => call.lane === "core")).toHaveLength(1);
    phase = "changed";
    releaseStatus();
    await expect
      .poll(() => calls.filter((call) => call.lane === "core").length)
      .toBe(2);
    await expect(
      page.getByText("Saved words before the network.", { exact: true }),
    ).toBeVisible();
  } finally {
    phase = "updated";
    releaseStatus();
    releaseCore();
  }
  await expect(
    page.getByText("Updated words after transcription.", { exact: true }),
  ).toBeVisible();
  // Publication does not wait for optional persistence. Establish the updated
  // restart precondition; exact fetch counts still guard against duplicate reads.
  expect(calls.filter((call) => call.lane === "core")).toHaveLength(2);
  await expect
    .poll(() => readPersistedPlayerRevisions(page))
    .toEqual([{ key: playerKey, revision: "b".repeat(64) }]);
  await reloadWithControlledCacheRestoration(
    page,
    async () =>
      (await page
        .getByText("Updated words after transcription.", { exact: true })
        .isVisible())
        ? calls
            .filter(
              (call) => call.phase === "updated" && call.lane === "status",
            )
            .map((call) => call.lane)
        : [],
    ["status"],
  );
  await expect
    .poll(
      () =>
        calls.filter(
          (call) => call.phase === "updated" && call.lane === "status",
        ).length,
    )
    .toBe(1);
  await expect(
    page.getByText("Updated words after transcription.", { exact: true }),
  ).toBeVisible();
  expect(await readPersistedPlayerRevisions(page)).toEqual([
    { key: playerKey, revision: "b".repeat(64) },
  ]);
  expect(calls.filter((call) => call.lane === "core")).toHaveLength(2);
});
