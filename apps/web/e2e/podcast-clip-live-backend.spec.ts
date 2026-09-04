import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const episodeId = 1;
const sourceDurationSeconds = 4.108;

test.skip(
  process.env.LUMORALINGO_PODCAST_CLIP_LIVE_BACKEND !== "1",
  "Runs only against the isolated local FastAPI Podcast Clip fixture.",
);

function fnv1a(value: string): string {
  let hash = 2_166_136_261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16_777_619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

function jwtSubject(token: string): string {
  const payload = token.split(".")[1];
  if (!payload) throw new Error("Login did not return a JWT payload");
  const normalized = payload.replace(/-/g, "+").replace(/_/g, "/");
  const decoded = JSON.parse(
    Buffer.from(normalized, "base64").toString("utf8"),
  ) as { sub?: string };
  if (!decoded.sub) throw new Error("JWT does not contain a subject");
  return decoded.sub;
}

async function seedDownloadedAudio(
  page: import("@playwright/test").Page,
  tokenSubject: string,
) {
  const sourceAudio = Buffer.from(
    readFileSync(
      fileURLToPath(
        new URL("./fixtures/podcast-clip-source.webm.base64", import.meta.url),
      ),
      "utf8",
    ).replace(/\s+/g, ""),
    "base64",
  );

  await page.route("**/__podcast-clip-live-cache-seed__", async (route) => {
    await route.fulfill({
      status: 200,
      contentType: "text/html",
      body: "<!doctype html><title>live cache seed</title>",
    });
  });
  await page.goto("/__podcast-clip-live-cache-seed__");
  await page.evaluate(
    async ({ audioBase64, cacheHash, cacheKey }) => {
      const bytes = Uint8Array.from(atob(audioBase64), (value) =>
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
      audioBase64: sourceAudio.toString("base64"),
      cacheHash: fnv1a(`${new URL(page.url()).origin}::${tokenSubject}`),
      cacheKey: `/api/podcast/episode/${episodeId}/download`,
    },
  );
}

test("Web UI completes Podcast Clip against real FastAPI and FFmpeg", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const suffix = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const email = `podcast-clip-browser-${suffix}@example.com`;
  const password = "local-browser-e2e-password";

  const registration = await request.post("/api/auth/register", {
    data: { email, password, username: `clip-browser-${suffix.slice(-8)}` },
  });
  expect(registration.status()).toBe(201);
  const login = await request.post("/api/auth/login", {
    data: { email, password },
  });
  expect(login.ok()).toBe(true);
  const tokens = (await login.json()) as {
    access_token: string;
    expires_in?: number;
    refresh_token?: string;
  };
  let observedPlanDuration: number | null = null;
  page.on("request", (outgoing) => {
    if (
      outgoing.method() === "POST" &&
      new URL(outgoing.url()).pathname ===
        `/api/podcast-review/episodes/${episodeId}/plans`
    ) {
      observedPlanDuration = Number(
        (outgoing.postDataJSON() as { audio_duration_seconds?: number })
          .audio_duration_seconds,
      );
    }
  });

  await page.addInitScript(
    (auth) => {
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
      accessToken: tokens.access_token,
      expiresIn: tokens.expires_in || 900,
      refreshToken: tokens.refresh_token,
    },
  );
  await seedDownloadedAudio(page, jwtSubject(tokens.access_token));

  await page.goto(`/player/podcast/${episodeId}?resume=1`);
  await expect(
    page.getByRole("heading", { name: "Podcast Clip End-to-End Fixture" }),
  ).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText("0:04", { exact: true }).first()).toBeVisible();

  await page.keyboard.press("Space");
  const clipButton = page.getByRole("button", {
    name: "Clip this moment (C)",
  });
  await expect(clipButton).toBeEnabled({ timeout: 20_000 });
  await page.waitForTimeout(500);
  await clipButton.click();
  await expect(page.getByText("Clip marked", { exact: true })).toBeVisible();

  const planTrigger = page.getByRole("button", { name: "Open Clip Plan" });
  if ((await planTrigger.getAttribute("aria-pressed")) !== "true") {
    await planTrigger.click();
  }
  await expect(
    page.getByRole("heading", { name: "Create review clips" }).first(),
  ).toBeVisible();
  await page
    .getByRole("button", { name: /^Save \d+ clips$/ })
    .first()
    .click();
  await expect(page.getByText(/Clips ready to review$/).first()).toBeVisible({
    timeout: 60_000,
  });

  await page.goto("/review/podcast-clips?queue=new");
  await expect(
    page.getByRole("heading", { name: "Podcast Clip End-to-End Fixture" }),
  ).toBeVisible({ timeout: 30_000 });
  await page.getByRole("button", { name: "Play clip", exact: true }).click();
  await page.waitForTimeout(500);
  const audioState = await page.locator("audio").evaluate((audio) => ({
    currentTime: audio.currentTime,
    errorCode: audio.error?.code || null,
    paused: audio.paused,
    readyState: audio.readyState,
  }));
  expect(audioState.errorCode).toBeNull();
  expect(audioState.currentTime > 0 || audioState.paused === false).toBe(true);

  await page.getByRole("button", { name: "Reveal transcript" }).click();
  await expect(
    page.getByText(/End-to-end transcript sentence/).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "Understood" }).click();
  await expect(
    page.getByRole("heading", { name: "Review complete" }),
  ).toBeVisible({ timeout: 20_000 });

  const inventory = await request.get("/api/podcast-review/inventory", {
    headers: { Authorization: `Bearer ${tokens.access_token}` },
  });
  expect(inventory.ok()).toBe(true);
  const inventoryBody = (await inventory.json()) as {
    new_count: number;
    pending_sync_count: number;
  };
  expect(inventoryBody.new_count).toBe(0);
  expect(inventoryBody.pending_sync_count).toBe(0);

  expect(observedPlanDuration).not.toBeNull();
  expect(
    Math.abs(Number(observedPlanDuration) - sourceDurationSeconds),
  ).toBeLessThan(0.2);
});
