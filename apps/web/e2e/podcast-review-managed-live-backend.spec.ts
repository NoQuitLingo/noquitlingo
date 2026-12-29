import { createHash, randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  expect,
  test,
  type APIRequestContext,
  type Page,
  type Response,
} from "@playwright/test";
import { SIGNUP_TERMS_VERSION } from "../../../packages/api/src/legalDocuments";
import type {
  PodcastClipPlanConfirmResponse,
  PodcastClipReceipt,
  PodcastClipPlanRequest,
  PodcastClipPlanResponse,
  PodcastReviewAnswerResponse,
  PodcastReviewAssetUploadResponse,
  PodcastReviewEvidenceResponse,
  PodcastReviewInventoryResponse,
  PodcastReviewSessionResponse,
} from "@noquitlingo/api";
import { seedPodcastOfflineFixture } from "./helpers/podcastOfflineFixture";
import { readCommittedBusinessRows } from "./helpers/interactionLocalData";

// This one handshake is supplied by the isolated Python runner, not an ambient
// account/provider configuration. No API/media routes or media methods are mocked.
// Seeding an owned download does NOT qualify the download UI. The shared fixture's
// controlled audiobook ASR engine is unused; Clip validation runs real native code.
const root = process.env.NOQUITLINGO_MANAGED_AUDIOBOOK_FIXTURE;
test.skip(
  !root,
  "Run the podcast review node in tests/e2e/test_managed_audiobook_browser.py",
);
test.describe.configure({ retries: 0 });
test.use({
  trace: "off",
  video: "off",
  screenshot: "off",
  actionTimeout: 15_000,
  navigationTimeout: 30_000,
});
test.setTimeout(210_000);

const sourceDuration = 4.108;
const prefix = "/api/podcast-review";
type Headers = Record<string, string>;
const sha256 = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");

async function account(request: APIRequestContext) {
  const nonce = randomUUID();
  const credentials = {
    email: `managed-podcast-${nonce}@example.com`,
    username: `clip-${nonce.slice(0, 8)}`,
    password: `${nonce}!Aa9`,
  };
  const registered = await request.post("/api/auth/register", {
    data: { ...credentials, terms_version: SIGNUP_TERMS_VERSION },
    timeout: 15_000,
  });
  expect(registered.status(), "Real registration").toBe(201);
  const login = await request.post("/api/auth/login", {
    data: credentials,
    timeout: 15_000,
  });
  expect(login.status(), "Real login").toBe(200);
  const { access_token } = await login.json();
  return { credentials, headers: { Authorization: `Bearer ${access_token}` } };
}

async function signIn(page: Page, user: Awaited<ReturnType<typeof account>>) {
  await page.goto("/login");
  await page
    .getByRole("button", { name: "Sign in with email", exact: true })
    .click();
  await page
    .getByRole("textbox", { name: "Email address", exact: true })
    .fill(user.credentials.email);
  await page
    .getByLabel("Password", { exact: true })
    .fill(user.credentials.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.waitForURL("**/nav");
}

async function getJson<T>(
  request: APIRequestContext,
  url: string,
  headers: Headers,
): Promise<T> {
  const response = await request.get(url, { headers, timeout: 15_000 });
  expect(response.status(), "Authoritative authenticated read").toBe(200);
  return response.json() as Promise<T>;
}

function multipartField(
  body: Buffer,
  contentType: string,
  name: string,
): Buffer {
  const boundary = /boundary="?([^";]+)"?/i.exec(contentType)?.[1];
  expect(Boolean(boundary), "Browser supplied a multipart boundary").toBe(true);
  const field = body.indexOf(Buffer.from(`name="${name}"`));
  expect(
    field,
    "Browser supplied the required multipart field",
  ).toBeGreaterThanOrEqual(0);
  const headerEnd = body.indexOf(Buffer.from("\r\n\r\n"), field);
  expect(headerEnd).toBeGreaterThan(field);
  const start = headerEnd + 4;
  const end = body.indexOf(Buffer.from(`\r\n--${boundary}`), start);
  expect(end).toBeGreaterThan(start);
  return body.subarray(start, end);
}

function matches(response: Response, pathname: string, method: string) {
  return (
    new URL(response.url()).pathname === pathname &&
    response.request().method() === method
  );
}

function matchesClipEvidence(
  response: Response,
  command: "clip.start" | "clip.answer",
) {
  return (
    matches(response, `${prefix}/local/evidence`, "POST") &&
    response.request().postDataJSON()?.command?.type === command
  );
}

function inventoryCounts(value: PodcastReviewInventoryResponse) {
  return {
    due: value.due_count,
    new: value.new_count,
    pending: value.pending_sync_count,
    failed: value.upload_failed_count,
  };
}

test("owned Podcast download becomes a private managed Clip and retains its first review", async ({
  page,
  request,
  playwright,
  baseURL,
}) => {
  let phase = "registration";
  let succeeded = false;
  const completed: string[] = [];
  const observations: Array<{
    phase: string;
    endpoint: string;
    method: string;
    status: number;
  }> = [];
  const byteChecks: Array<{
    label: string;
    method: string;
    status: number;
    bytes: number;
    conditional: boolean;
    range: boolean;
    privateDelivery: boolean;
  }> = [];
  const counts: Record<string, number> = {};
  const checks: Record<string, boolean> = {};
  const uploads: Response[] = [];
  let sourceFallbackRequests = 0;
  let pageErrors = 0;
  let sessionStarts = 0;
  const fixture = JSON.parse(
    await readFile(path.join(root!, "podcast-fixture.json"), "utf8"),
  ) as {
    id: number;
    title: string;
  };
  expect(Number.isSafeInteger(fixture.id) && fixture.id > 0).toBe(true);
  const evidencePath = `${prefix}/episodes/${fixture.id}/evidence`;
  const planPath = `${prefix}/episodes/${fixture.id}/plans`;
  const scopeKey = `podcast-episode:${fixture.id}`;

  // Passive bounded diagnostics: no auth/session bodies, tokens, transcript,
  // raw URLs, multipart payloads, storage keys or arbitrary error strings.
  page.on("pageerror", () => pageErrors++);
  page.on("request", (req) => {
    const pathname = new URL(req.url()).pathname;
    if (
      pathname === "/__podcast-offline-only__.webm" ||
      pathname === `/api/podcast/episode/${fixture.id}/audio` ||
      pathname === `/api/podcast/episode/${fixture.id}/download`
    )
      sourceFallbackRequests++;
  });
  page.on("response", (response) => {
    const pathname = new URL(response.url()).pathname;
    let endpoint: string | undefined;
    if (pathname === evidencePath) endpoint = "evidence";
    else if (pathname === planPath) endpoint = "plan";
    else if (/^\/api\/podcast-review\/plans\/\d+\/confirm$/.test(pathname))
      endpoint = "confirm";
    else if (/^\/api\/podcast-review\/clips\/\d+\/asset$/.test(pathname)) {
      endpoint = "upload";
      if (response.request().method() === "PUT") uploads.push(response);
    } else if (pathname.startsWith(`${prefix}/assets/`)) endpoint = "asset";
    else if (pathname === `${prefix}/inventory`) endpoint = "inventory";
    else if (matchesClipEvidence(response, "clip.start")) {
      endpoint = "session";
      sessionStarts++;
    } else if (matchesClipEvidence(response, "clip.answer"))
      endpoint = "answer";
    else if (pathname.startsWith(`${prefix}/local/prepare/`))
      endpoint = "prepare";
    else if (
      /^\/api\/podcast-review\/sessions\/\d+\/items\/\d+\/answer$/.test(
        pathname,
      )
    )
      endpoint = "answer";
    if (endpoint && observations.length < 100) {
      observations.push({
        phase,
        endpoint,
        method: response.request().method(),
        status: response.status(),
      });
    }
  });

  // A fresh, cookieless context is essential: omitting Authorization on an
  // authenticated context is not anonymous for media's refresh-cookie admission.
  const anonymous = await playwright.request.newContext({
    baseURL,
    timeout: 15_000,
  });
  const foreign = await playwright.request.newContext({
    baseURL,
    timeout: 15_000,
  });
  try {
    const alice = await account(request);
    const bob = await account(foreign);
    await signIn(page, alice);
    completed.push(phase);

    phase = "owned-offline-admission";
    const audioBase64 = (
      await readFile(
        new URL("./fixtures/podcast-clip-source.webm.base64", import.meta.url),
        "utf8",
      )
    ).replace(/\s+/g, "");
    await seedPodcastOfflineFixture(page, fixture.id, {
      audioBase64,
      includeInDownloads: true,
    });
    const restored = page.waitForResponse((response) =>
      matches(response, evidencePath, "GET"),
    );
    await page.goto(`/player/podcast/${fixture.id}`);
    await expect(
      page.getByRole("heading", { name: fixture.title, exact: true }),
    ).toBeVisible();
    expect((await restored).status()).toBe(200);
    await expect(page.getByText("0:04", { exact: true }).first()).toBeVisible();
    await page.getByTitle("Expand Study Log").click();
    const planTrigger = page.getByRole("button", {
      name: "Open Clip Plan",
      exact: true,
    });
    await expect(planTrigger).toBeEnabled();
    await planTrigger.click();
    await expect(
      page
        .getByRole("heading", { name: "Create review Clips", exact: true })
        .first(),
    ).toBeVisible();
    completed.push(phase);

    phase = "manual-evidence-and-real-plan";
    // Play and pause through actual controls so the manual mark has a real
    // positive media position. No injected clock, currentTime, or play method.
    await page.getByRole("button", { name: "Play audio", exact: true }).click();
    const clipButton = page.getByRole("button", {
      name: "Clip this moment (C)",
      exact: true,
    });
    await expect(clipButton).toBeEnabled();
    await expect(
      page.locator("[data-audio-progress-time] > span").first(),
    ).toHaveText(/^0:0[1-3]$/);
    await page
      .getByRole("button", { name: "Pause audio", exact: true })
      .click();
    const [markedResponse, planResponse] = await Promise.all([
      page.waitForResponse((response) =>
        matches(response, evidencePath, "PUT"),
      ),
      page.waitForResponse((response) => matches(response, planPath, "POST")),
      clipButton.click(),
    ]);
    expect(markedResponse.status(), "Manual evidence persistence").toBe(200);
    const marked =
      (await markedResponse.json()) as PodcastReviewEvidenceResponse;
    expect(marked.id).toBeGreaterThan(0);
    expect(marked.kind).toBe("manual_clip");
    expect(marked.session_key).toBe(scopeKey);
    expect(marked.learning_language).toBe("en");
    expect(marked.episode_id).toBe(fixture.id);
    expect(marked.position_seconds).toBeGreaterThan(0);
    expect(planResponse.status(), "Real planner").toBe(200);
    const plan = (await planResponse.json()) as PodcastClipPlanResponse;
    const planInput = planResponse
      .request()
      .postDataJSON() as PodcastClipPlanRequest;
    expect(planInput.session_key).toBe(scopeKey);
    expect(
      Math.abs(Number(planInput.audio_duration_seconds) - sourceDuration),
    ).toBeLessThan(0.1);
    expect(plan.id).toBeGreaterThan(0);
    expect(plan.status).toBe("draft");
    expect(plan.manual_count).toBe(1);
    expect(plan.candidate_count).toBe(1);
    expect(plan.selected_count).toBe(1);
    const candidate = plan.candidates[0];
    expect(candidate.is_manual).toBe(true);
    expect(candidate.reasons).toContain("manual_clip");
    expect(candidate.start_seconds).toBeGreaterThanOrEqual(0);
    expect(candidate.end_seconds).toBeLessThanOrEqual(sourceDuration + 0.01);
    expect(candidate.end_seconds - candidate.start_seconds).toBeGreaterThan(3);
    const persistedEvidence = await getJson<PodcastReviewEvidenceResponse[]>(
      request,
      `${evidencePath}?session_key=${encodeURIComponent(scopeKey)}&learning_language=en`,
      alice.headers,
    );
    expect(
      persistedEvidence.some(
        (item) => item.id === marked.id && item.kind === "manual_clip",
      ),
    ).toBe(true);
    await expect(
      page.getByText("1 of 1 selected", { exact: true }).first(),
    ).toBeVisible();
    completed.push(phase);

    phase = "real-confirmation";
    const confirmedResponse = page.waitForResponse((response) =>
      matches(response, `${prefix}/plans/${plan.id}/confirm`, "POST"),
    );
    await page
      .getByRole("button", { name: "Save 1 Clip", exact: true })
      .first()
      .click();
    const confirmation = await confirmedResponse;
    expect(
      confirmation.status(),
      "Real confirmation creates the Clip identity",
    ).toBe(200);
    const confirmed =
      (await confirmation.json()) as PodcastClipPlanConfirmResponse;
    expect(confirmed.plan.id).toBe(plan.id);
    expect(confirmed.plan.status).toBe("confirmed");
    expect(confirmed.clips.length).toBe(1);
    const pendingClip = confirmed.clips[0];
    expect(pendingClip.id).toBeGreaterThan(0);
    expect(pendingClip.status).toBe("awaiting_upload");
    expect(pendingClip.asset_id).toBeNull();
    expect(pendingClip.candidate_key).toBe(candidate.candidate_key);
    completed.push(phase);

    phase = "browser-cut-native-validation-managed-publication";
    await expect
      .poll(() => uploads.length, {
        timeout: 60_000,
        message:
          "Actual browser multipart PUT must finish native validation/publication",
      })
      .toBe(1);
    const upload = uploads[0];
    expect(
      matches(upload, `${prefix}/clips/${pendingClip.id}/asset`, "PUT"),
    ).toBe(true);
    counts.uploadStatus = upload.status();
    expect(upload.status(), "Managed review asset upload").toBe(200);
    const multipart = upload.request().postDataBuffer();
    expect(Boolean(multipart), "Actual browser multipart bytes observed").toBe(
      true,
    );
    const contentType = upload.request().headers()["content-type"] ?? "";
    expect(contentType).toContain("multipart/form-data");
    expect(
      multipart!.includes(
        Buffer.from(`filename="podcast-clip-${pendingClip.id}.m4a"`),
      ),
    ).toBe(true);
    const cutAudio = multipartField(multipart!, contentType, "audio");
    counts.uploadBytes = cutAudio.length;
    expect(cutAudio.length).toBeGreaterThan(4_000);
    expect(cutAudio.toString("ascii", 4, 8)).toBe("ftyp");
    expect(cutAudio.indexOf(Buffer.from("mp4a"))).toBeGreaterThan(0);
    const cutHash = sha256(cutAudio);
    expect(
      multipartField(multipart!, contentType, "source_sha256").toString(
        "ascii",
      ),
    ).toBe(cutHash);
    const publication =
      (await upload.json()) as PodcastReviewAssetUploadResponse;
    const clip = publication.clip;
    expect(clip.id).toBe(pendingClip.id);
    expect(clip.status).toBe("ready_new");
    expect(clip.upload_error).toBeNull();
    expect(clip.asset_id).toBeGreaterThan(0);
    expect(clip.source_sha256).toBe(cutHash);
    expect(clip.asset_sha256).toBe(cutHash);
    expect(clip.asset_url).toBe(`${prefix}/assets/${clip.asset_id}`);
    checks.canonicalUploadHashesMatch = true;
    await expect(
      page.getByText("1 Clip ready to review.", { exact: true }).first(),
    ).toBeVisible();
    // Confirmation refreshes to an empty draft while coverage remains usable.
    const saveNoMore = page
      .getByRole("button", { name: "Save 0 Clips", exact: true })
      .first();
    await expect(saveNoMore).toBeDisabled();
    const coverage = page
      .getByRole("slider", { name: "Coverage", exact: true })
      .first();
    await expect(coverage).toBeEnabled();
    await coverage.focus();
    await coverage.press("End");
    await expect(coverage).toHaveValue("3");
    await expect(saveNoMore).toBeDisabled();
    completed.push(phase);

    phase = "private-managed-http";
    const assetUrl = clip.asset_url!;
    const readBytes = async (
      label: string,
      client: APIRequestContext,
      method: "GET" | "HEAD",
      headers: Headers,
      expected: number,
      extra: Headers = {},
    ) => {
      const response = await client.fetch(assetUrl, {
        method,
        headers: { ...headers, ...extra },
        maxRedirects: 0,
        timeout: 15_000,
      });
      const body = await response.body();
      const metadata = response.headers();
      byteChecks.push({
        label,
        method,
        status: response.status(),
        bytes: body.length,
        conditional: Boolean(extra["If-None-Match"]),
        range: Boolean(extra.Range),
        privateDelivery:
          metadata["cache-control"]?.startsWith("private,") === true,
      });
      expect(response.status(), `${label}: ${method}`).toBe(expected);
      expect(metadata.location).toBeUndefined();
      if ([200, 206, 304].includes(expected)) {
        expect(metadata["cache-control"]).toBe("private, max-age=0");
        expect(metadata["x-noquitlingo-local-retention"]).toBe("v1");
        expect(metadata["x-noquitlingo-content-key"]).toBe(
          `podcast-review-audio/${clip.asset_id}/v1`,
        );
        expect(metadata["x-noquitlingo-content-revision"]).toBe(
          clip.asset_sha256,
        );
      } else if (expected === 416) {
        expect(metadata["cache-control"]).toBe("private, no-store");
      }
      if ([200, 206].includes(expected)) {
        expect(metadata["content-type"]).toBe("audio/mp4");
        expect(metadata["accept-ranges"]).toBe("bytes");
        expect(metadata.etag).toBeTruthy();
      }
      if (method === "HEAD" || expected === 304) expect(body.length).toBe(0);
      return { body, metadata };
    };
    const full = await readBytes(
      "owner-full",
      request,
      "GET",
      alice.headers,
      200,
    );
    expect(full.body.length).toBe(Number(full.metadata["content-length"]));
    checks.originalCanonicalBytesPreserved = full.body.equals(cutAudio);
    expect(
      checks.originalCanonicalBytesPreserved,
      "Server GET preserves the exact browser-cut canonical M4A",
    ).toBe(true);
    expect(sha256(full.body)).toBe(clip.asset_sha256);
    const etag = full.metadata.etag;
    const head = await readBytes(
      "owner-metadata",
      request,
      "HEAD",
      alice.headers,
      200,
    );
    expect(head.metadata["content-length"]).toBe(String(cutAudio.length));
    expect(head.metadata.etag).toBe(etag);
    for (const method of ["GET", "HEAD"] as const) {
      const conditional = await readBytes(
        "owner-hot-validator",
        request,
        method,
        alice.headers,
        304,
        { "If-None-Match": etag },
      );
      expect(conditional.metadata.etag).toBe(etag);
      const range = await readBytes(
        "owner-range",
        request,
        method,
        alice.headers,
        206,
        { Range: "bytes=0-31", "If-Range": etag },
      );
      expect(range.metadata["content-range"]).toBe(
        `bytes 0-31/${cutAudio.length}`,
      );
      expect(range.metadata["content-length"]).toBe("32");
      expect(range.metadata.etag).toBe(etag);
      if (method === "GET")
        expect(range.body.equals(cutAudio.subarray(0, 32))).toBe(true);
    }
    const invalidRange = await readBytes(
      "owner-unsatisfiable-range",
      request,
      "GET",
      alice.headers,
      416,
      { Range: `bytes=${cutAudio.length}-` },
    );
    expect(invalidRange.metadata["content-range"]).toBe(
      `bytes */${cutAudio.length}`,
    );
    for (const [label, client, headers, expected] of [
      ["foreign", foreign, bob.headers, 404],
      ["anonymous", anonymous, {}, 401],
    ] as const) {
      for (const method of ["GET", "HEAD"] as const) {
        for (const extra of [
          {},
          { "If-None-Match": etag },
          { Range: "bytes=0-31", "If-None-Match": etag },
        ] as Headers[]) {
          const denied = await readBytes(
            label,
            client,
            method,
            headers,
            expected,
            extra,
          );
          expect(denied.metadata.etag).toBeUndefined();
          expect(denied.metadata["content-range"]).toBeUndefined();
          expect(denied.metadata["content-type"]).not.toBe("audio/mp4");
        }
      }
    }
    completed.push(phase);

    phase = "inventory-and-real-review-playback";
    const inventory = await getJson<PodcastReviewInventoryResponse>(
      request,
      `${prefix}/inventory`,
      alice.headers,
    );
    expect(inventoryCounts(inventory)).toEqual({
      due: 0,
      new: 1,
      pending: 0,
      failed: 0,
    });
    expect(inventory.first_new_clip?.id).toBe(clip.id);
    expect(inventory.first_new_clip?.asset_url).toBe(assetUrl);
    const foreignInventory = await getJson<PodcastReviewInventoryResponse>(
      foreign,
      `${prefix}/inventory`,
      bob.headers,
    );
    expect(inventoryCounts(foreignInventory)).toEqual({
      due: 0,
      new: 0,
      pending: 0,
      failed: 0,
    });
    await page.goto("/review?category=podcast");
    const episode = page.getByRole("button", {
      name: fixture.title,
      exact: true,
    });
    await expect(episode).toBeEnabled();
    const sessionResponse = page.waitForResponse((response) =>
      matchesClipEvidence(response, "clip.start"),
    );
    await episode.click();
    const started = await sessionResponse;
    expect(started.status()).toBe(200);
    const startReceipt = (await started.json()) as PodcastClipReceipt;
    expect(startReceipt.command_type).toBe("clip.start");
    const sessionId = Number(startReceipt.result.session_id);
    expect(sessionId).toBeGreaterThan(0);
    const session = await getJson<PodcastReviewSessionResponse>(
      request,
      `${prefix}/sessions/${sessionId}`,
      alice.headers,
    );
    expect(session.total_count).toBe(1);
    expect(session.items[0].clip.id).toBe(clip.id);
    await expect(page).toHaveURL(
      (url) =>
        url.pathname === "/review/podcast-clips" &&
        url.searchParams.get("episode") === String(fixture.id),
    );
    const review = page.getByRole("main");
    await expect(
      review.getByRole("heading", { name: clip.title, exact: true }),
    ).toBeVisible();
    const audio = review.locator('audio[src^="blob:"]');
    await expect(audio).toHaveCount(1);
    await page.getByRole("button", { name: "Play Clip", exact: true }).click();
    await expect
      .poll(
        () =>
          audio.evaluate((element) => {
            const media = element as HTMLAudioElement;
            return (
              !media.paused &&
              media.currentTime > 0.2 &&
              media.readyState >= 2 &&
              media.error === null
            );
          }),
        {
          timeout: 15_000,
          message: "Real managed review audio must decode and advance",
        },
      )
      .toBe(true);
    const baseline = await audio.evaluate(
      (element) => (element as HTMLAudioElement).currentTime,
    );
    await expect
      .poll(() =>
        audio.evaluate((element) => (element as HTMLAudioElement).currentTime),
      )
      .toBeGreaterThan(baseline + 0.15);
    checks.reviewPlaybackAdvanced = true;
    await page.getByRole("button", { name: "Pause Clip", exact: true }).click();
    completed.push(phase);

    phase = "first-answer-and-schedule";
    await page
      .getByRole("button", { name: "Reveal transcript", exact: true })
      .click();
    await expect(
      review.getByRole("paragraph").filter({ hasText: clip.transcript }),
    ).toBeVisible();
    const answerResponse = page.waitForResponse((response) =>
      matchesClipEvidence(response, "clip.answer"),
    );
    await page.getByRole("button", { name: "Understood", exact: true }).click();
    const answered = await answerResponse;
    expect(answered.status(), "Real first-answer scheduling").toBe(200);
    const answerReceipt = (await answered.json()) as PodcastClipReceipt;
    expect(answerReceipt.command_type).toBe("clip.answer");
    const answer = answerReceipt.result as Omit<
      PodcastReviewAnswerResponse,
      "session"
    >;
    expect(answer.answer_id).toBeGreaterThan(0);
    expect(answer.review_item_id).toBeGreaterThan(0);
    expect(answer.transition_id).toBeGreaterThan(0);
    expect(answer.rating).toBe("Hard");
    expect(Date.parse(answer.next_due_at)).toBeGreaterThan(
      Date.parse(answer.answered_at),
    );
    const scheduledInventory = await getJson<PodcastReviewInventoryResponse>(
      request,
      `${prefix}/inventory`,
      alice.headers,
    );
    expect(inventoryCounts(scheduledInventory)).toEqual({
      due: 0,
      new: 0,
      pending: 0,
      failed: 0,
    });
    const expectedDueAt = answer.next_due_at.replace(/\+00:00$/, "Z");
    expect(scheduledInventory.next_due_at).toBe(expectedDueAt);
    await expect(
      review.getByText("Review complete", { exact: true }),
    ).toBeVisible();
    completed.push(phase);

    // Wait for the real local journal acknowledgment before destroying the
    // document; the receipt has committed scheduling on the server already.
    await expect
      .poll(async () =>
        (await readCommittedBusinessRows(page, "review-sessions")).some(
          (row) =>
            row.value.head === null &&
            (row.value.session as { status?: string } | undefined)?.status ===
              "completed",
        ),
      )
      .toBe(true);
    phase = "authoritative-reload";
    const startsBeforeReload = sessionStarts;
    await page.reload();
    const afterReload = await getJson<PodcastReviewInventoryResponse>(
      request,
      `${prefix}/inventory`,
      alice.headers,
    );
    expect(inventoryCounts(afterReload)).toEqual({
      due: 0,
      new: 0,
      pending: 0,
      failed: 0,
    });
    expect(afterReload.first_new_clip).toBeNull();
    expect(afterReload.next_due_at).toBe(expectedDueAt);
    await expect(
      review.getByText("Review complete", { exact: true }),
    ).toBeVisible();
    expect(sessionStarts).toBe(startsBeforeReload);
    const retained = await getJson<PodcastReviewSessionResponse>(
      request,
      `${prefix}/sessions/${session.id}`,
      alice.headers,
    );
    expect(retained.status).toBe("completed");
    expect(retained.current_position).toBe(1);
    expect(retained.items.length).toBe(1);
    expect(retained.items[0].id).toBe(session.items[0].id);
    expect(retained.items[0].status).toBe("answered");
    expect(retained.items[0].clip.id).toBe(clip.id);
    expect(retained.items[0].clip.status).toBe("scheduled");
    expect(retained.items[0].clip.asset_url).toBe(assetUrl);
    expect(retained.items[0].clip.source_sha256).toBe(cutHash);
    expect(retained.items[0].clip.asset_sha256).toBe(cutHash);
    expect(uploads.length).toBe(1);
    expect(
      sourceFallbackRequests,
      "Owned download must not fetch publisher/proxy audio",
    ).toBe(0);
    expect(pageErrors, "Browser runtime errors").toBe(0);
    completed.push(phase);
    succeeded = true;
  } finally {
    await Promise.all([anonymous.dispose(), foreign.dispose()]);
    // Retained even when an assertion fails. Only finite stages/statuses/counts
    // and booleans; no body snapshots, transcripts, credentials or media bytes.
    await writeFile(
      path.join(root!, "podcast-review-browser-evidence.json"),
      JSON.stringify(
        {
          phase,
          succeeded,
          completed,
          counts: {
            ...counts,
            uploads: uploads.length,
            sessionStarts,
            sourceFallbackRequests,
            pageErrors,
          },
          checks,
          observations,
          byteChecks,
        },
        null,
        2,
      ),
    );
  }
});
