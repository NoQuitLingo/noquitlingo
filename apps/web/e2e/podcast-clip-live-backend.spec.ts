import { randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { expect, test } from "@playwright/test";
import type {
  PodcastClipPlanRequest,
  PodcastReviewAssetUploadResponse,
  PodcastReviewInventoryResponse,
} from "@lumoralingo/api";
import { SIGNUP_TERMS_VERSION } from "../../../packages/api/src/legalDocuments";
import { seedPodcastOfflineFixture } from "./helpers/podcastOfflineFixture";

// tests/helpers/managed_audiobook_browser_server.py owns the disposable DB,
// episode and transcript. Never register against an ambient development server.
const root = process.env.LUMORALINGO_MANAGED_AUDIOBOOK_FIXTURE;
const sourceDurationSeconds = 4.108;

test.skip(
  process.env.LUMORALINGO_PODCAST_CLIP_LIVE_BACKEND !== "1" || !root,
  "Runs only against the isolated local FastAPI Podcast Clip fixture.",
);
test.describe.configure({ retries: 0 });
test.use({
  storageState: { cookies: [], origins: [] },
  trace: "off",
  video: "off",
  screenshot: "off",
});

function podcastFixture(baseURL: string | undefined) {
  const api = process.env.VITE_API_TARGET;
  const webPort = process.env.LUMORALINGO_WEB_E2E_PORT;
  if (
    !root ||
    !webPort ||
    !/^[1-9]\d{3,4}$/.test(webPort) ||
    webPort === "5173" ||
    baseURL !== `http://127.0.0.1:${webPort}` ||
    !api ||
    !/^http:\/\/127\.0\.0\.1:[1-9]\d{3,4}$/.test(api) ||
    api === "http://127.0.0.1:8000" ||
    api === baseURL ||
    process.env.LUMORALINGO_WEB_E2E_REUSE_SERVER !== "0" ||
    !existsSync(path.join(root, "server-ready")) ||
    existsSync(path.join(root, "server-stop"))
  ) {
    throw new Error("Expected the running, isolated loopback Podcast fixture");
  }
  const fixture = JSON.parse(
    readFileSync(path.join(root, "podcast-fixture.json"), "utf8"),
  ) as { id: number; title: string };
  expect(Number.isSafeInteger(fixture.id) && fixture.id > 0).toBe(true);
  expect(fixture.title).toBe("Managed browser podcast episode");
  return fixture;
}

test("Web UI completes Podcast Clip against real FastAPI and FFmpeg", async ({
  page,
  request,
  baseURL,
}) => {
  test.setTimeout(120_000);
  const { id: episodeId, title } = podcastFixture(baseURL);
  const suffix = randomUUID();
  const email = `podcast-clip-browser-${suffix}@example.com`;
  const password = `${randomUUID()}!Aa9`;

  const registration = await request.post("/api/auth/register", {
    maxRedirects: 0,
    data: {
      email,
      password,
      username: `clip-browser-${suffix.slice(-8)}`,
      terms_version: SIGNUP_TERMS_VERSION,
    },
  });
  expect(registration.status()).toBe(201);
  const login = await request.post("/api/auth/login", {
    maxRedirects: 0,
    data: { email, password },
  });
  expect(login.status()).toBe(200);
  const tokens = (await login.json()) as {
    access_token: string;
    expires_in?: number;
    refresh_token?: string;
  };

  await page.addInitScript(
    (auth) => {
      if (location.origin !== auth.origin || window !== window.top) return;
      window.localStorage.setItem("access_token", auth.accessToken);
      window.localStorage.setItem(
        "token_expiry",
        String(Date.now() + auth.expiresIn * 1000),
      );
      if (auth.refreshToken) {
        window.localStorage.setItem("refresh_token", auth.refreshToken);
      }
    },
    {
      origin: baseURL,
      accessToken: tokens.access_token,
      expiresIn: tokens.expires_in || 900,
      refreshToken: tokens.refresh_token,
    },
  );
  await seedPodcastOfflineFixture(page, episodeId, {
    audioBase64: readFileSync(
      new URL("./fixtures/podcast-clip-source.webm.base64", import.meta.url),
      "utf8",
    ).replace(/\s+/g, ""),
    includeInDownloads: true,
  });

  await page.goto(`/player/podcast/${episodeId}?resume=1`);
  await expect(
    page.getByRole("heading", { name: title, exact: true }),
  ).toBeVisible({ timeout: 30_000 });
  const clock = page.locator("[data-audio-progress-time] > span");
  await expect(clock.last()).toHaveText("0:04");
  await expect(clock.last()).toBeVisible();

  await page.getByRole("button", { name: "Play audio", exact: true }).click();
  const clipButton = page.getByRole("button", {
    name: "Clip this moment (C)",
  });
  await expect(clipButton).toBeEnabled({ timeout: 20_000 });
  await expect(clock.first()).toHaveText(/^0:0[1-3]$/);
  await page.getByRole("button", { name: "Pause audio", exact: true }).click();
  const [planRequest] = await Promise.all([
    page.waitForRequest(
      (outgoing) =>
        outgoing.method() === "POST" &&
        new URL(outgoing.url()).pathname ===
          `/api/podcast-review/episodes/${episodeId}/plans`,
    ),
    clipButton.click(),
  ]);
  await expect(page.getByText("Clip marked", { exact: true })).toBeVisible();
  const plan = planRequest.postDataJSON() as PodcastClipPlanRequest;
  expect(plan.session_key).toBe(`podcast-episode:${episodeId}`);
  expect(plan.learning_language).toBe("en");
  // Distinguish the WebM duration from the RSS metadata's whole four seconds.
  expect(
    Math.abs(Number(plan.audio_duration_seconds) - sourceDurationSeconds),
  ).toBeLessThan(0.1);

  await page.getByTitle("Expand Study Log").click();
  const studyLog = page.getByRole("complementary", { name: "Study Log" });
  await studyLog.getByRole("button", { name: "Open Clip Plan" }).click();
  await expect(
    studyLog.getByRole("heading", { name: "Create review Clips" }),
  ).toBeVisible();
  const [upload] = await Promise.all([
    page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        /^\/api\/podcast-review\/clips\/\d+\/asset$/.test(
          new URL(response.url()).pathname,
        ),
      { timeout: 60_000 },
    ),
    studyLog.getByRole("button", { name: "Save 1 Clip", exact: true }).click(),
  ]);
  expect(upload.status()).toBe(200);
  const { clip } = (await upload.json()) as PodcastReviewAssetUploadResponse;
  expect(clip.episode_id).toBe(episodeId);
  expect(clip.is_manual).toBe(true);
  expect(clip.status).toBe("ready_new");
  expect(clip.transcript).toContain("Clip verification sentence");
  await expect(
    page
      .getByRole("region", { name: "Notifications" })
      .getByText("1 Clip ready to review.", { exact: true }),
  ).toBeVisible({ timeout: 60_000 });

  await page.goto(`/review/podcast-clips?episode=${episodeId}`);
  const review = page.getByRole("main");
  await expect(review.locator("audio")).toHaveAttribute("src", /^blob:/, {
    timeout: 30_000,
  });
  await review.getByRole("button", { name: "Play Clip", exact: true }).click();
  await expect
    .poll(() =>
      review.locator("audio").evaluate((audio) => {
        if (!(audio instanceof HTMLAudioElement))
          throw new Error("Expected a clip audio element");
        return {
          advanced: audio.currentTime > 0,
          errorCode: audio.error?.code ?? null,
          paused: audio.paused,
          ready: audio.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA,
        };
      }),
    )
    .toEqual({ advanced: true, errorCode: null, paused: false, ready: true });

  await review.getByRole("button", { name: "Reveal transcript" }).click();
  await expect(
    review.getByRole("paragraph").filter({ hasText: clip.transcript }),
  ).toBeVisible();
  // The UI can complete locally before the answer reaches the server.
  const [answer] = await Promise.all([
    page.waitForResponse(
      (response) =>
        new URL(response.url()).pathname ===
          "/api/podcast-review/local/evidence" &&
        response.request().method() === "POST" &&
        response.request().postDataJSON()?.command?.type === "clip.answer",
    ),
    review.getByRole("button", { name: "Understood" }).click(),
  ]);
  expect(answer.status()).toBe(200);
  await expect(
    review.getByText("Review complete", { exact: true }),
  ).toBeVisible({ timeout: 20_000 });

  const inventory = await request.get("/api/podcast-review/inventory", {
    maxRedirects: 0,
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  expect(inventory.status()).toBe(200);
  const inventoryBody =
    (await inventory.json()) as PodcastReviewInventoryResponse;
  expect(inventoryBody.new_count).toBe(0);
  expect(inventoryBody.pending_sync_count).toBe(0);
  expect(inventoryBody.upload_failed_count).toBe(0);
});
