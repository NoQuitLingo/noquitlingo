import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";

function requireEnv(name) {
  const value = process.env[name]?.trim();
  assert(value, `${name} is required`);
  return value;
}

function numberEnv(name, fallback) {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  assert(
    Number.isFinite(value) && value > 0,
    `${name} must be a positive number`,
  );
  return value;
}

function boolEnv(name) {
  return /^(1|true|yes)$/i.test(process.env[name]?.trim() || "");
}

const appUrl =
  process.env.NOQUITLINGO_PERF_APP_URL?.trim() || "http://127.0.0.1:5173";
const backendUrl = requireEnv("NOQUITLINGO_PERF_BACKEND_URL");
const contentRoot = requireEnv("NOQUITLINGO_PERF_CONTENT_ROOT");
const audioMapPath = requireEnv("NOQUITLINGO_PERF_PODCAST_AUDIO_MAP");
const expectedDownloads = numberEnv("NOQUITLINGO_PERF_EXPECTED_DOWNLOADS", 7);
const warmBudgetMs = numberEnv("NOQUITLINGO_PERF_BUDGET_MS", 1500);
const coldBudgetMs = numberEnv("NOQUITLINGO_PERF_COLD_BUDGET_MS", 2500);
const downloadsUrl = new URL("/podcast/downloads", appUrl).toString();
const libraryUrl = new URL("/podcast", appUrl).toString();

async function waitForDownloadCount(page) {
  await page
    .getByRole("status", { name: "Offline downloads status" })
    .waitFor({ state: "visible", timeout: 30_000 });
  await page.waitForFunction(
    ({ count, label }) =>
      document
        .querySelector('[role="status"][aria-label="Offline downloads status"]')
        ?.textContent?.includes(`${count} ${label}`) === true,
    {
      count: expectedDownloads,
      label: expectedDownloads === 1 ? "Episode" : "Episodes",
    },
    { timeout: 30_000 },
  );
}

export default {
  name: "podcast-downloads",
  appUrl,
  timeoutMs: 30_000,
  enforceBudget: boolEnv("NOQUITLINGO_PERF_ENFORCE_BUDGET"),
  authentication: {
    backendUrl,
    accountId: requireEnv("NOQUITLINGO_PERF_ACCOUNT_ID"),
    email: requireEnv("NOQUITLINGO_PERF_EMAIL"),
    password: requireEnv("NOQUITLINGO_PERF_PASSWORD"),
  },
  desktopSettings: {
    desktopRuntimeMode: "cloud",
    cloudSyncEnabled: true,
    backendOverrideEnabled: false,
    backendBaseUrl: "",
    desktopContentDownloadDir: contentRoot,
  },
  requestFilter: (request) =>
    request.url.includes("/api/") ||
    request.url.includes("PodcastDownloadsView"),
  async prepare({ session, writeAppDataJson }) {
    assert(session?.scope, "Authenticated offline scope is unavailable");
    const index = JSON.parse(readFileSync(audioMapPath, "utf8"));
    assert.equal(index.version, 2, "Export a current v2 podcast audio index");
    assert.equal(
      index.scope,
      session.scope,
      "Podcast audio index belongs to a different account or backend",
    );
    const audioMap = index.records;
    assert(
      audioMap && typeof audioMap === "object",
      "Podcast audio records are unavailable",
    );
    assert.equal(
      Object.keys(audioMap).length,
      expectedDownloads,
      `Expected ${expectedDownloads} podcast audio records`,
    );
    const normalizedRoot = contentRoot.replace(/\\/g, "/").toLowerCase();
    for (const record of Object.values(audioMap)) {
      assert(
        typeof record?.path === "string" &&
          record.path
            .replace(/\\/g, "/")
            .toLowerCase()
            .startsWith(`${normalizedRoot.replace(/\/+$/, "")}/`),
        "Podcast audio map contains a path outside NOQUITLINGO_PERF_CONTENT_ROOT",
      );
    }
    const scopeDigest = createHash("sha256")
      .update(session.scope)
      .digest("hex");
    await writeAppDataJson(
      `noquitlingo/desktop_exported_audio_map_v2_${scopeDigest}.json`,
      index,
    );
  },
  measurements: [
    {
      name: "cold-direct",
      runs: 1,
      budgetMs: coldBudgetMs,
      afterReadyMs: 150,
      start: ({ page }) =>
        page.goto(downloadsUrl, {
          waitUntil: "domcontentloaded",
          timeout: 30_000,
        }),
      waitUntil: ({ page }) => waitForDownloadCount(page),
    },
    {
      name: "library-to-downloads",
      runs: numberEnv("NOQUITLINGO_PERF_RUNS", 3),
      budgetMs: warmBudgetMs,
      afterReadyMs: 150,
      async beforeEach({ page }) {
        if (page.url().includes("/podcast/downloads")) {
          await page.getByRole("button", { name: /^Library$/ }).click();
        } else if (page.url() !== libraryUrl) {
          await page.goto(libraryUrl, { waitUntil: "domcontentloaded" });
        }
        await page.waitForURL(/\/podcast(?:\?|$)/, { timeout: 30_000 });
        await page.getByText(/\d+ subscriptions/).waitFor({
          state: "visible",
          timeout: 30_000,
        });
        await page.waitForTimeout(250);
      },
      start: ({ page }) =>
        page.getByRole("button", { name: /^Downloads(?:\s+\d+)?$/ }).click(),
      waitUntil: ({ page }) => waitForDownloadCount(page),
    },
  ],
};
