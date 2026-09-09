import { expect, test, type Page, type Route } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  fulfillCommonAuthenticatedRoute,
  fulfillDictionaryRoute,
  fulfillJson,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";

const episodeId = "9308";
const clipPlanScopeKey = `podcast-episode:${episodeId}`;
const sessionId = 930800;
const clipId = 930801;
const sourceDurationSeconds = 4.108;
const staleRssDurationSeconds = 2.5;
const resumePositionSeconds = 2.6;
const candidateStartSeconds = 0.5;
const candidateEndSeconds = 3.95;

const transcriptSegments = Array.from({ length: 4 }, (_, index) => ({
  type: "audio_segment",
  text: `Clip verification sentence ${index + 1}.`,
  sentences: [`Clip verification sentence ${index + 1}.`],
  start_time: index,
  end_time: index + 0.9,
}));

function fnv1a(value: string): string {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

async function seedDownloadedPodcastAudio(page: Page, audio: Buffer) {
  await page.route("**/__podcast-clip-cache-seed__", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title>cache seed</title>",
    });
  });
  await page.goto("/__podcast-clip-cache-seed__");
  await page.evaluate(
    async ({ wavBase64, cacheHash, cacheKey }) => {
      const bytes = Uint8Array.from(atob(wavBase64), (value) =>
        value.charCodeAt(0),
      );
      const cache = await caches.open(`podcast-audio-cache::${cacheHash}`);
      await cache.put(
        cacheKey,
        new Response(bytes, {
          headers: {
            "Content-Length": String(bytes.byteLength),
            "Content-Type": "audio/webm",
          },
        }),
      );
    },
    {
      wavBase64: audio.toString("base64"),
      cacheHash: fnv1a(`${new URL(page.url()).origin}::e2e-user`),
      cacheKey: `/api/podcast/episode/${episodeId}/download`,
    },
  );
}

function planResponse(manual: boolean, confirmed = false) {
  return {
    id: 93081,
    episode_id: Number(episodeId),
    session_key: clipPlanScopeKey,
    batch_number: 1,
    revision: 1,
    status: confirmed ? "confirmed" : "draft",
    coverage: 1,
    coverage_label: "Focused",
    candidate_count: 1,
    selected_count: confirmed ? 1 : 0,
    manual_count: manual ? 1 : 0,
    estimated_minutes: 1,
    algorithm_version: "podcast-clip-plan-v3-semantic-window",
    candidates: [
      {
        candidate_key: "clip-v3:e2e-segment-2",
        start_seconds: candidateStartSeconds,
        end_seconds: candidateEndSeconds,
        transcript: "Clip verification sentence 3.",
        previous_context: "Clip verification sentence 2.",
        next_context: "Clip verification sentence 4.",
        reasons: manual ? ["manual_clip"] : ["replay"],
        score: manual ? 100 : 12,
        is_manual: manual,
      },
    ],
    created_at: "2026-08-29T00:00:00.000Z",
    confirmed_at: confirmed ? "2026-08-29T00:01:00.000Z" : null,
  };
}

function clipResponse(status: "awaiting_upload" | "ready_new") {
  return {
    id: clipId,
    episode_id: Number(episodeId),
    candidate_key: "clip-v3:e2e-segment-2",
    title: "Clip verification sentence 3.",
    source_title: "Podcast Clip Browser E2E",
    start_seconds: candidateStartSeconds,
    end_seconds: candidateEndSeconds,
    duration_seconds: candidateEndSeconds - candidateStartSeconds,
    transcript: "Clip verification sentence 3.",
    previous_context: "Clip verification sentence 2.",
    next_context: "Clip verification sentence 4.",
    reasons: ["manual_clip"],
    is_manual: true,
    status,
    upload_error: null,
    asset_id: status === "ready_new" ? 930802 : null,
    asset_sha256: status === "ready_new" ? "a".repeat(64) : null,
    source_sha256: status === "ready_new" ? "b".repeat(64) : null,
    asset_url:
      status === "ready_new" ? "/api/podcast-review/assets/930802" : null,
  };
}

async function handlePlayerSupportRoute(route: Route, url: URL) {
  switch (url.pathname) {
    case `/api/podcast/episode/${episodeId}/position`:
      await fulfillJson(route, {
        position_seconds: resumePositionSeconds,
        progress_percent: 83,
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
    case "/api/sentence-study/detect-collocations-batch":
      await fulfillJson(route, { results: {} });
      return true;
    case "/api/sentence-study/prefetch-collocations":
    case "/api/content/activity":
      await fulfillJson(route, {});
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
    case `/api/podcast/episode/${episodeId}/position/sync`:
      await fulfillJson(route, { ok: true });
      return true;
    default:
      return false;
  }
}

test("downloaded Podcast Clip completes browser cut, upload, and first review", async ({
  page,
}) => {
  test.setTimeout(90_000);
  const sourceAudio = readFileSync(
    fileURLToPath(
      new URL("./fixtures/podcast-clip-source.webm.base64", import.meta.url),
    ),
    "utf8",
  );
  const sourceAudioBytes = Buffer.from(
    sourceAudio.replace(/\s+/g, ""),
    "base64",
  );
  const planRequests: Array<Record<string, unknown>> = [];
  let manualEvidence = false;
  let assetReady = false;
  let uploadedAsset: Buffer | null = null;
  let uploadedMultipart: Buffer | null = null;
  let uploadContentType = "";
  let answered = false;

  await installAuthenticatedSession(page);
  await seedDownloadedPodcastAudio(page, sourceAudioBytes);
  await installStrictApiMock(page, "Podcast Clip v1", async (route, url) => {
    if (await fulfillCommonAuthenticatedRoute(route, url)) return true;
    if (await fulfillNavBootstrapRoute(route, url)) return true;
    if (await fulfillDictionaryRoute(route, url)) return true;
    if (await handlePlayerSupportRoute(route, url)) return true;

    if (url.pathname === "/api/review/queue") {
      await fulfillJson(route, { items: [], count: 0 });
      return true;
    }

    if (url.pathname === "/api/reading-review/queue") {
      await fulfillJson(route, { items: [], due_count: 0, total_count: 0 });
      return true;
    }

    if (url.pathname === `/api/content/player/podcast/${episodeId}`) {
      await fulfillJson(route, {
        id: `podcast:${episodeId}`,
        source_type: "podcast",
        title: "Podcast Clip Browser E2E",
        audio_url: `/api/podcast/episode/${episodeId}/audio`,
        blocks: transcriptSegments,
        metadata: {
          episode_id: Number(episodeId),
          transcript_revision: "legacy",
          feed_id: 93,
          feed_title: "Clip Verification Feed",
          duration_seconds: staleRssDurationSeconds,
          position_seconds: resumePositionSeconds,
          is_finished: false,
        },
      });
      return true;
    }

    if (url.pathname === "/api/podcast/episodes/batch") {
      await fulfillJson(route, [
        {
          episode: {
            id: Number(episodeId),
            title: "Podcast Clip Browser E2E",
            guid: "clip-fixture",
            transcript_status: "completed",
            audio_url: `/api/podcast/episode/${episodeId}/audio`,
            duration_seconds: staleRssDurationSeconds,
          },
          feed: { id: 93, title: "Clip Verification Feed" },
        },
      ]);
      return true;
    }

    if (url.pathname === "/api/podcast/transcription-jobs/batch") {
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
    }

    if (url.pathname === `/api/podcast/episode/${episodeId}/audio`) {
      await route.fulfill({
        status: 200,
        contentType: "audio/webm",
        body: sourceAudioBytes,
      });
      return true;
    }

    if (url.pathname === "/api/podcast/session/start-v2") {
      await fulfillJson(route, {
        session_id: sessionId,
        session_token: "podcast-clip-browser-token",
        tracking_version: 2,
        started_at: "2026-08-29T00:00:00.000Z",
      });
      return true;
    }

    if (url.pathname === `/api/podcast-review/episodes/${episodeId}/evidence`) {
      if (route.request().method() === "GET") {
        await fulfillJson(route, []);
        return true;
      }
      const body = await readJsonBody<Record<string, unknown>>(route);
      manualEvidence = true;
      await fulfillJson(route, {
        id: 93083,
        episode_id: Number(episodeId),
        ...body,
      });
      return true;
    }

    if (url.pathname === `/api/podcast-review/episodes/${episodeId}/plans`) {
      planRequests.push(await readJsonBody<Record<string, unknown>>(route));
      await fulfillJson(route, planResponse(manualEvidence));
      return true;
    }

    if (url.pathname === "/api/podcast-review/plans/93081/confirm") {
      await fulfillJson(route, {
        plan: planResponse(true, true),
        clips: [clipResponse("awaiting_upload")],
      });
      return true;
    }

    if (url.pathname === `/api/podcast-review/clips/${clipId}/asset`) {
      uploadedMultipart = route.request().postDataBuffer();
      uploadContentType = route.request().headers()["content-type"] ?? "";
      uploadedAsset = extractMultipartAudio(
        uploadedMultipart,
        uploadContentType,
      );
      assetReady = true;
      await fulfillJson(route, {
        clip: clipResponse("ready_new"),
        reused: false,
      });
      return true;
    }

    if (url.pathname === "/api/podcast-review/inventory") {
      await fulfillJson(route, {
        due_count: 0,
        new_count: assetReady && !answered ? 1 : 0,
        pending_sync_count: 0,
        upload_failed_count: 0,
        next_due_at: null,
        first_due_clip: null,
        first_new_clip:
          assetReady && !answered ? clipResponse("ready_new") : null,
      });
      return true;
    }

    if (url.pathname === "/api/podcast-review/sessions") {
      await fulfillJson(route, {
        id: 93084,
        queue_kind: "new",
        status: "active",
        started_at: "2026-08-29T00:02:00.000Z",
        completed_at: null,
        current_position: 0,
        total_count: 1,
        items: [
          {
            id: 93085,
            position: 0,
            status: "pending",
            clip: clipResponse("ready_new"),
          },
        ],
      });
      return true;
    }

    if (
      url.pathname === "/api/podcast-review/sessions/93084/items/93085/answer"
    ) {
      answered = true;
      await fulfillJson(route, {
        answer_id: 93086,
        review_item_id: 93087,
        transition_id: 93088,
        rating: "Hard",
        answered_at: "2026-08-29T00:03:00.000Z",
        next_due_at: "2026-08-30T00:03:00.000Z",
        session: {
          id: 93084,
          queue_kind: "new",
          status: "completed",
          started_at: "2026-08-29T00:02:00.000Z",
          completed_at: "2026-08-29T00:03:00.000Z",
          current_position: 1,
          total_count: 1,
          items: [
            {
              id: 93085,
              position: 0,
              status: "answered",
              clip: clipResponse("ready_new"),
            },
          ],
        },
      });
      return true;
    }

    if (url.pathname === "/api/podcast-review/assets/930802") {
      await route.fulfill({
        status: 200,
        contentType: uploadedAsset ? "audio/mp4" : "audio/webm",
        body: uploadedAsset ?? sourceAudioBytes,
      });
      return true;
    }

    return false;
  });

  await page.goto(`/player/podcast/${episodeId}?resume=1`);
  await expect(
    page.getByRole("heading", { name: "Podcast Clip Browser E2E" }),
  ).toBeVisible();
  await expect(page.getByText("0:04", { exact: true }).first()).toBeVisible();

  await page.getByTitle("Expand study basket").click();
  const planTrigger = page.getByRole("button", { name: "Open Clip Plan" });
  await expect(planTrigger).toBeVisible();
  await expect(planTrigger).toBeEnabled();
  await planTrigger.click();
  await expect(planTrigger).toHaveAttribute("aria-pressed", "true");
  const planTitle = page
    .getByRole("heading", { name: "Create review clips" })
    .first();
  await expect(planTitle).toBeVisible();
  await expect(
    page.getByText("0 manual clips + 1 strongest signals").first(),
  ).toBeVisible();

  await page.keyboard.press("Space");
  const clipButton = page.getByRole("button", {
    name: "Clip this moment (C)",
  });
  await expect(clipButton).toBeEnabled({ timeout: 15_000 });
  await clipButton.click();
  await expect(page.getByText("Clip marked", { exact: true })).toBeVisible();

  if ((await planTrigger.getAttribute("aria-pressed")) !== "true") {
    await planTrigger.click();
  }
  await expect(planTrigger).toHaveAttribute("aria-pressed", "true");
  await expect(planTitle).toBeVisible();
  await expect(
    page.getByText("1 manual clips + 0 strongest signals").first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Save 1 clip" }).first().click();

  await expect(
    page.getByText("1 Clip ready to review.", { exact: true }).first(),
  ).toBeVisible({ timeout: 45_000 });
  expect(planRequests.length).toBeGreaterThan(0);
  expect(
    planRequests.every((request) => request.session_key === clipPlanScopeKey),
  ).toBe(true);
  expect(
    planRequests.some(
      (request) =>
        Math.abs(
          Number(request.audio_duration_seconds) - sourceDurationSeconds,
        ) < 0.2,
    ),
  ).toBe(true);
  expect(uploadedMultipart).not.toBeNull();
  expect(uploadedMultipart!.byteLength).toBeGreaterThan(4_000);
  expect(uploadContentType).toContain("multipart/form-data");
  expect(uploadedMultipart!.toString("utf8")).toContain(
    `filename="podcast-clip-${clipId}.m4a"`,
  );
  expect(uploadedAsset).not.toBeNull();
  expect(uploadedAsset!.byteLength).toBeGreaterThan(4_000);
  expect(isM4aAudio(uploadedAsset!)).toBe(true);

  await page.goto("/review/podcast-clips?queue=new");
  await expect(
    page.getByRole("heading", { name: "Clip verification sentence 3." }),
  ).toBeVisible();
  await expect(
    page.getByRole("navigation", { name: "Review modes" }),
  ).toHaveCount(0);
  await expect(
    page.getByRole("button", { name: "Back to Podcast Review" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Play clip", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Pause clip", exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Reveal transcript" }).click();
  await expect(
    page
      .getByRole("paragraph")
      .filter({ hasText: "Clip verification sentence 3." }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Understood" }).click();
  await expect(
    page.getByRole("heading", { name: "Review complete" }),
  ).toBeVisible();
  expect(answered).toBe(true);
  await expect(
    page.getByRole("navigation", { name: "Review modes" }),
  ).toHaveCount(0);
  await page.getByRole("link", { name: "Back to Podcast Review" }).click();
  await expect(page).toHaveURL(/\/review\?tab=podcast/);
  await expect(
    page.getByRole("navigation", { name: "Review modes" }),
  ).toBeVisible();
});

function extractMultipartAudio(
  body: Buffer | null,
  contentType: string,
): Buffer | null {
  if (!body) return null;
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1];
  if (!boundary) return null;
  const fieldIndex = body.indexOf(Buffer.from('name="audio"'));
  if (fieldIndex < 0) return null;
  const dataStartMarker = Buffer.from("\r\n\r\n");
  const headerEnd = body.indexOf(dataStartMarker, fieldIndex);
  if (headerEnd < 0) return null;
  const dataStart = headerEnd + dataStartMarker.byteLength;
  const dataEnd = body.indexOf(Buffer.from(`\r\n--${boundary}`), dataStart);
  return dataEnd > dataStart
    ? Buffer.from(body.subarray(dataStart, dataEnd))
    : null;
}

function isM4aAudio(body: Buffer): boolean {
  return (
    body.indexOf(Buffer.from("ftyp")) === 4 &&
    body.indexOf(Buffer.from("mp4a")) > 0 &&
    body.indexOf(Buffer.from([0x1a, 0x45, 0xdf, 0xa3])) < 0
  );
}
