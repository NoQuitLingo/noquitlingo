import { expect, test, type Page } from "@playwright/test";
import { installPodcastTestAudio } from "./helpers/podcastTestAudio";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";

async function readPersistedPlayerRevisions(page: Page) {
  return page.evaluate(async () => {
    const name = "lumoralingo-client-read-cache";
    const databases = await indexedDB.databases();
    if (!databases.some((database) => database.name === name)) return [];
    const db = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(name);
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error("Cache snapshot unavailable"));
    });
    try {
      const transaction = db.transaction("entries", "readonly");
      const request = transaction.objectStore("entries").getAll();
      const rows = await new Promise<typeof request.result>(
        (resolve, reject) => {
          request.onsuccess = () => resolve(request.result);
          request.onerror = () =>
            reject(new Error("Cache snapshot unavailable"));
        },
      );
      return rows
        .filter((row) => row.domain === "player-core")
        .map((row) => ({
          key: row.key,
          revision: JSON.parse(row.payload).metadata?.subtitle_revision,
        }));
    } finally {
      db.close();
    }
  });
}

const playerKey = JSON.stringify([
  "player-core",
  "player-core-v1",
  "audiobook:book",
  { locale: "en-US", track: 0 },
]);

test("casual audiobook restores subtitles before metadata/progress and refreshes a changed revision in place", async ({
  page,
}) => {
  await installAuthenticatedSession(page);
  await installPodcastTestAudio(page);
  let phase = "warm";
  let jobStatus = "completed";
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
      await route.fulfill({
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
          job: { id: "job", status: jobStatus },
        },
      });
      return true;
    }
    if (url.pathname === "/api/content/audiobook/book/transcribe") {
      calls.push({ phase, lane: "command" });
      jobStatus = "queued";
      await route.fulfill({
        json: { status: "pending", job: { id: "retry-job", status: "queued" } },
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
  await page.goto("/audiobook/book?origin=remote");
  await expect(
    page.getByText("Saved words before the network.", { exact: true }),
  ).toBeVisible();
  expect(await readPersistedPlayerRevisions(page)).toEqual([
    { key: playerKey, revision: "a".repeat(64) },
  ]);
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
      .toEqual(["progress", "status"]);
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
  // A successful core read commits before publication. Assert that boundary
  // directly: polling disk could hide a later, unintended duplicate fetch.
  expect(await readPersistedPlayerRevisions(page)).toEqual([
    { key: playerKey, revision: "b".repeat(64) },
  ]);
  await page.reload({ waitUntil: "domcontentloaded" });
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
  jobStatus = "failed";
  await page.reload({ waitUntil: "domcontentloaded" });
  await expect(
    page.getByText("We couldn't generate subtitles. Try again.", {
      exact: true,
    }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Try again", exact: true }).click();
  await expect
    .poll(() => calls.filter((call) => call.lane === "command").length)
    .toBe(1);
  await expect(
    page.getByText("Updated words after transcription.", { exact: true }),
  ).toBeVisible();
  expect(calls.filter((call) => call.lane === "core")).toHaveLength(2);
});
