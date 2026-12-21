import { expect, test, type Page, type Route } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
import {
  fulfillPlayerCore,
  retentionHeaders,
  fulfillIdleInteractionRoute,
  fulfillActivityReceipt,
  readCommittedBusinessRows,
  interactionBasis,
} from "./helpers/interactionLocalData";
import {
  fulfillClientCapabilitiesRoute,
  fulfillCommonAuthenticatedRoute,
  fulfillDictionaryRoute,
  fulfillJson,
  fulfillNavBootstrapRoute,
  installAuthenticatedSession,
  installStrictApiMock,
  readJsonBody,
} from "./helpers/apiMock";

import { seedPodcastOfflineFixture } from "./helpers/podcastOfflineFixture";

const episodeId = "9308";
const episodeTitle = "Podcast Clip Browser E2E";
const feedId = 93;
const feedTitle = "Clip Verification Feed";
const episodeUnit = `episode:${episodeId}`;
const sourceId = `podcast:${feedId}`;
const clipPlanScopeKey = `podcast-episode:${episodeId}`;
const clipIdentity = { learning_language: "en", transcript_revision: "legacy" };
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

async function seedDownloadedPodcastAudio(page: Page, audio: Buffer) {
  await seedPodcastOfflineFixture(page, Number(episodeId), {
    audioBase64: audio.toString("base64"),
  });
}

function planResponse(manual: boolean, confirmed = false) {
  return {
    id: 93081,
    episode_id: Number(episodeId),
    ...clipIdentity,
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

function clipResponse(
  status: "awaiting_upload" | "ready_new",
  assetSha256 = "a".repeat(64),
) {
  return {
    id: clipId,
    episode_id: Number(episodeId),
    ...clipIdentity,
    candidate_key: "clip-v3:e2e-segment-2",
    title: "Clip verification sentence 3.",
    source_title: episodeTitle,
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
    asset_sha256: status === "ready_new" ? assetSha256 : null,
    source_sha256: status === "ready_new" ? "b".repeat(64) : null,
    asset_url:
      status === "ready_new" ? "/api/podcast-review/assets/930802" : null,
  };
}

async function handlePlayerSupportRoute(route: Route, url: URL) {
  switch (url.pathname) {
    case "/api/client-capabilities":
      return fulfillClientCapabilitiesRoute(route, url, {
        captions: {
          state: "available",
          mode: "streaming",
          max_seconds: 120,
        },
        podcast_alignment: {
          state: "available",
          window_seconds: 15,
          max_window_seconds: 30,
        },
      });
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
    case "/api/podcast/current-list/context":
      expect(route.request().method()).toBe("POST");
      await fulfillJson(route, { status: "ok" });
      return true;
    case "/api/podcast/session/local-activity":
    case "/api/content/activity":
      await fulfillActivityReceipt(route);
      return true;
    case "/api/sentence-study/prefetch-collocations":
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
    case `/api/podcast/episode/${episodeId}/position/completion-sync`: {
      expect(route.request().method()).toBe("POST");
      const body = await readJsonBody<Record<string, unknown>>(route);
      expect(body).toMatchObject({
        sync_kind: "completion",
        is_finished: true,
        duration_seconds: Math.round(sourceDurationSeconds),
      });
      expect(Number(body.position_seconds)).toBeCloseTo(
        sourceDurationSeconds,
        1,
      );
      await fulfillJson(route, { success: true, is_finished: true });
      return true;
    }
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
  let assetSha256 = "a".repeat(64);
  const clipContentRevision = `sha256:${"c".repeat(64)}`;
  const nextDueAt = new Date(Date.now() + 86_400_000).toISOString();
  const clipSelection = () => ({
    ...clipIdentity,
    clip_id: clipId,
    basis: interactionBasis,
    content_revision: clipContentRevision,
  });
  const clipEvidence: Array<Record<string, unknown>> = [];
  const clipReceipts = new Map<string, Record<string, unknown>>();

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

    if (
      [
        "/api/review-workspace/sources",
        "/api/review-workspace/units",
        "/api/review-workspace/entries",
      ].includes(url.pathname)
    ) {
      expect(route.request().method()).toBe("GET");
      expect(url.searchParams.get("category")).toBe("podcast");
      const sources = url.pathname.endsWith("/sources");
      const entries = url.pathname.endsWith("/entries");
      expect(url.searchParams.get("unit_id")).toBe(
        entries ? episodeUnit : null,
      );
      expect(url.searchParams.get("source_id")).toBeNull();
      const counts = {
        entry_count: assetReady ? 1 : 0,
        eligible_task_count: assetReady && !answered ? 1 : 0,
      };
      const task = {
        learning_language: clipIdentity.learning_language,
        key: `podcast_clip:${clipId}`,
        kind: "podcast_clip",
        item_id: clipId,
        source_id: sourceId,
        unit_id: episodeUnit,
        eligible: assetReady && !answered,
        queue_kind: answered ? "due" : "new",
        cycle: answered ? 93088 : 0,
        due_at: answered ? nextDueAt : null,
      };
      const probeKeys = url.searchParams.getAll("probe_task_keys");
      expect(probeKeys.every((key) => key === task.key)).toBe(true);
      const clip = clipResponse("ready_new", assetSha256);
      const row = sources
        ? {
            id: sourceId,
            title: feedTitle,
            index_initial: "C",
            sort_key: feedTitle.toLowerCase(),
            unit_count: 1,
            ...counts,
          }
        : entries
          ? {
              id: task.key,
              kind: "clip",
              task,
              text: clip.transcript,
              context: clip.transcript,
              start_seconds: clip.start_seconds,
              end_seconds: clip.end_seconds,
              clip: { ...clip, status: answered ? "scheduled" : "ready_new" },
            }
          : {
              id: episodeUnit,
              source_id: sourceId,
              source_title: feedTitle,
              title: episodeTitle,
              source_type: "podcast",
              unit_index: -Number(episodeId),
              episode_id: Number(episodeId),
              preview: clip.transcript,
              ...counts,
            };
      await fulfillJson(route, {
        items: assetReady ? [{ ...row, material_status: "canonical" }] : [],
        total_count: counts.entry_count,
        ...counts,
        next_cursor: null,
        version: !assetReady ? "empty" : answered ? "scheduled" : "ready",
        complete: true,
        initials: sources && assetReady ? { C: 1 } : {},
        contributions: probeKeys.map((key) => ({
          key,
          counted: task.eligible,
          task: task.eligible ? task : null,
        })),
      });
      return true;
    }

    if (url.pathname === `/api/content/player/podcast/${episodeId}`) {
      await fulfillPlayerCore(route, {
        id: `podcast:${episodeId}`,
        source_type: "podcast",
        title: episodeTitle,
        audio_url: `/api/podcast/episode/${episodeId}/audio`,
        blocks: transcriptSegments,
        metadata: {
          episode_id: Number(episodeId),
          transcript_revision: "legacy",
          feed_id: feedId,
          feed_title: feedTitle,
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
            title: episodeTitle,
            guid: "clip-fixture",
            transcript_status: "completed",
            audio_url: `/api/podcast/episode/${episodeId}/audio`,
            duration_seconds: staleRssDurationSeconds,
          },
          feed: { id: feedId, title: feedTitle },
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
      expect(body).toMatchObject({ ...clipIdentity, kind: "manual_clip" });
      manualEvidence = true;
      await fulfillJson(route, {
        id: 93083,
        episode_id: Number(episodeId),
        ...body,
      });
      return true;
    }

    if (url.pathname === `/api/podcast-review/episodes/${episodeId}/plans`) {
      const plan = await readJsonBody<Record<string, unknown>>(route);
      expect(plan).toMatchObject(clipIdentity);
      planRequests.push(plan);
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
      expect(uploadedAsset).not.toBeNull();
      assetSha256 = createHash("sha256").update(uploadedAsset!).digest("hex");
      assetReady = true;
      await fulfillJson(route, {
        clip: clipResponse("ready_new", assetSha256),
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
          assetReady && !answered
            ? clipResponse("ready_new", assetSha256)
            : null,
      });
      return true;
    }

    if (
      [
        "/api/podcast-review/local/prepare/new",
        "/api/podcast-review/local/prepare/due",
      ].includes(url.pathname) &&
      route.request().method() === "GET"
    ) {
      const queue = url.pathname.endsWith("/new") ? "new" : "due";
      const requestedEpisode = url.searchParams.get("episode_id");
      const ready = queue === "new" && assetReady && !answered;
      if (requestedEpisode !== null) {
        expect(requestedEpisode).toBe(episodeId);
        expect(url.searchParams.get("preferred_clip_id")).toBe(String(clipId));
        expect(ready).toBe(true);
      }
      await fulfillJson(route, {
        protocol_version: 1,
        queue_kind: queue,
        episode_id: requestedEpisode ? Number(requestedEpisode) : null,
        session_id: null,
        prepared_at: new Date().toISOString(),
        inventory: {
          due_count: 0,
          new_count: assetReady && !answered ? 1 : 0,
          pending_sync_count: 0,
          upload_failed_count: 0,
          next_due_at: null,
        },
        items: ready
          ? [
              {
                ...clipSelection(),
                clip: clipResponse("ready_new", assetSha256),
              },
            ]
          : [],
      });
      return true;
    }
    if (
      url.pathname === "/api/podcast-review/local/evidence" &&
      route.request().method() === "POST"
    ) {
      const body = await readJsonBody<{
        protocol_version: number;
        operation_id: string;
        command: Record<string, unknown>;
      }>(route);
      expect(body.protocol_version).toBe(1);
      expect(body.operation_id).toMatch(/^[a-f0-9-]{36}$/);
      const previous = clipReceipts.get(body.operation_id!);
      if (previous) {
        expect(
          clipEvidence.find((item) => item.operation_id === body.operation_id),
        ).toEqual(body);
        await fulfillJson(route, previous);
        return true;
      }
      expect(["clip.start", "clip.answer"]).toContain(body.command!.type);
      let result: Record<string, unknown>;
      if (body.command!.type === "clip.start") {
        expect(body.command).toEqual({
          type: "clip.start",
          queue_kind: "new",
          episode_id: Number(episodeId),
          expected_session_id: null,
          selection: [clipSelection()],
        });
        result = { session_id: 93084 };
      } else {
        expect(body.command).toMatchObject({
          type: "clip.answer",
          subject: clipSelection(),
          outcome: "understood",
          assistance: { transcript: true },
        });
        const start = clipEvidence.find(
          (item) =>
            (item.command as Record<string, unknown>).type === "clip.start",
        );
        expect(body.command!.session).toBe(start?.operation_id);
        answered = true;
        result = {
          answer_id: 93086,
          review_item_id: 93087,
          transition_id: 93088,
          rating: "Hard",
          answered_at: "2026-08-29T00:03:00Z",
          next_due_at: nextDueAt,
        };
      }
      clipEvidence.push(body);
      const receipt = {
        protocol_version: 1,
        operation_id: body.operation_id,
        command_type: body.command!.type,
        result,
      };
      clipReceipts.set(body.operation_id!, receipt);
      await fulfillJson(route, receipt);
      return true;
    }

    if (url.pathname === "/api/podcast-review/assets/930802") {
      await route.fulfill({
        status: 200,
        contentType: "audio/mp4",
        headers: {
          ...retentionHeaders("podcast-review-audio/930802/v1", assetSha256),
          "content-length": String(uploadedAsset!.byteLength),
        },
        body: uploadedAsset!,
      });
      return true;
    }

    return fulfillIdleInteractionRoute(route, url);
  });

  await page.goto(`/player/podcast/${episodeId}?resume=1`);
  await expect(page.getByRole("heading", { name: episodeTitle })).toBeVisible();
  await expect(page.getByText("0:04", { exact: true }).first()).toBeVisible();

  await expect(
    page.getByRole("heading", { name: "Create review Clips" }),
  ).toBeHidden();
  await page.getByTitle("Expand Study Log").click();
  const planTrigger = page.getByRole("button", { name: "Open Clip Plan" });
  await expect(planTrigger).toBeVisible();
  await expect(planTrigger).toBeEnabled();
  const waitForPlan = () =>
    page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname ===
          `/api/podcast-review/episodes/${episodeId}/plans` &&
        response.ok(),
    );
  const [initialPlan] = await Promise.all([waitForPlan(), planTrigger.click()]);
  await expect(planTrigger).toHaveAttribute("aria-pressed", "true");
  const planTitle = page
    .getByRole("heading", { name: "Create review Clips" })
    .first();
  await expect(planTitle).toBeVisible();
  const selection = page.getByText("1 of 1 selected", { exact: true }).first();
  await expect(selection).toBeVisible();
  expect(await initialPlan.json()).toMatchObject({
    manual_count: 0,
    candidates: [{ is_manual: false, reasons: ["replay"] }],
  });

  await page.keyboard.press("Space");
  const clipButton = page.getByRole("button", {
    name: "Clip this moment (C)",
  });
  await expect(clipButton).toBeEnabled({ timeout: 15_000 });
  const [markedPlan] = await Promise.all([waitForPlan(), clipButton.click()]);
  await expect(page.getByText("Clip marked", { exact: true })).toBeVisible();

  if ((await planTrigger.getAttribute("aria-pressed")) !== "true") {
    await planTrigger.click();
  }
  await expect(planTrigger).toHaveAttribute("aria-pressed", "true");
  await expect(planTitle).toBeVisible();
  await expect(selection).toBeVisible();
  expect(await markedPlan.json()).toMatchObject({
    manual_count: 1,
    candidates: [{ is_manual: true, reasons: ["manual_clip"] }],
  });
  await page.getByRole("button", { name: "Save 1 Clip" }).first().click();

  await expect(
    page
      .getByRole("region", { name: "Notifications" })
      .getByText("1 Clip ready to review.", { exact: true }),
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

  // Open the actual Review workspace entry. Its episode-scoped preparation
  // selects the uploaded clip regardless of passive global queue refreshes.
  await page.goto("/review?category=podcast");
  const podcastsTab = page.getByRole("tab", { name: "Podcasts", exact: true });
  await expect(podcastsTab).toHaveAttribute("aria-selected", "true");
  await page.getByRole("button", { name: episodeTitle, exact: true }).click();
  await expect(page).toHaveURL(
    (url) =>
      url.pathname === "/review/podcast-clips" &&
      url.searchParams.get("episode") === episodeId,
  );
  const review = page.getByRole("main");
  await expect(
    review.getByRole("heading", { name: "Clip verification sentence 3." }),
  ).toBeVisible();
  await expect(podcastsTab).toHaveCount(0);
  const back = page.getByRole("button", { name: "Back to list" }).first();
  await expect(back).toBeVisible();
  // Wait for the acquired M4A to be attached, not merely for the entry title.
  await expect(review.locator("audio")).toHaveAttribute("src", /^blob:/);
  await review.getByRole("button", { name: "Play Clip", exact: true }).click();
  await expect(
    review.getByRole("button", { name: "Pause Clip", exact: true }),
  ).toBeVisible();
  await review.getByRole("button", { name: "Reveal transcript" }).click();
  await expect(
    review
      .getByRole("paragraph")
      .filter({ hasText: /^Clip verification sentence 3\.$/ }),
  ).toBeVisible();
  await expect(
    review.getByText("Review complete", { exact: true }),
  ).toHaveCount(0);
  await review.getByRole("button", { name: "Understood" }).click();
  await expect(
    review.getByText("Review complete", { exact: true }),
  ).toBeVisible();
  await expect.poll(() => answered).toBe(true);
  expect(
    clipEvidence.map((item) => (item.command as Record<string, unknown>).type),
  ).toEqual(["clip.start", "clip.answer"]);
  await expect
    .poll(async () =>
      (await readCommittedBusinessRows(page, "review-sessions"))
        .filter((row) => row.value.session)
        .map((row) => row.value.session),
    )
    .toContainEqual(
      expect.objectContaining({
        scope_key: episodeUnit,
        status: "completed",
        current_position: 1,
        total_count: 1,
      }),
    );
  await expect(podcastsTab).toHaveCount(0);
  await back.click();
  await expect(page).toHaveURL("/review?category=podcast&restore=1");
  await expect(podcastsTab).toHaveAttribute("aria-selected", "true");
  await expect(
    page
      .getByRole("main", { name: "Episodes" })
      .getByRole("button", { name: episodeTitle, exact: true }),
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
