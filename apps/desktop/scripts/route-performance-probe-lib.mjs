import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import { getElectronTestSandboxArgs } from "./electron-runtime-lib.mjs";
import { createCacheScope } from "../../../packages/shared/src/clientCache/identity.ts";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const defaultMainEntry = join(scriptDir, "..", "out", "main", "index.js");
const sensitiveQueryKey =
  /(access.?token|authorization|cookie|email|key|media.?token|password|refresh.?token|secret|token)/i;
const sensitiveQueryValue =
  /([?&](?:access.?token|authorization|cookie|email|key|media.?token|password|refresh.?token|secret|token)=)[^&\s]+/gi;

function roundMs(value) {
  return Math.round(value * 10) / 10;
}

function percentile(sortedValues, ratio) {
  if (sortedValues.length === 0) return null;
  const index = Math.max(
    0,
    Math.min(
      sortedValues.length - 1,
      Math.ceil(sortedValues.length * ratio) - 1,
    ),
  );
  return sortedValues[index];
}

export function summarizeDurations(values) {
  const sorted = values
    .filter((value) => typeof value === "number" && Number.isFinite(value))
    .map(roundMs)
    .sort((left, right) => left - right);
  if (sorted.length === 0) {
    return {
      count: 0,
      minMs: null,
      p50Ms: null,
      p95Ms: null,
      maxMs: null,
      averageMs: null,
    };
  }

  return {
    count: sorted.length,
    minMs: sorted[0],
    p50Ms: percentile(sorted, 0.5),
    p95Ms: percentile(sorted, 0.95),
    maxMs: sorted.at(-1),
    averageMs: roundMs(
      sorted.reduce((total, value) => total + value, 0) / sorted.length,
    ),
  };
}

export function sanitizeDiagnosticUrl(rawUrl) {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.username) parsed.username = "redacted";
    if (parsed.password) parsed.password = "redacted";
    for (const key of Array.from(parsed.searchParams.keys())) {
      if (sensitiveQueryKey.test(key)) {
        parsed.searchParams.set(key, "<redacted>");
      }
    }
    return parsed.toString();
  } catch {
    return sanitizeDiagnosticText(rawUrl);
  }
}

export function sanitizeDiagnosticText(value) {
  return String(value)
    .replace(/(\/\/)[^/@\s]+@/g, "$1<redacted>@")
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer <redacted>")
    .replace(sensitiveQueryValue, "$1<redacted>")
    .replace(
      /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
      "<redacted-jwt>",
    );
}

export function createRequestTimeline(
  page,
  { now = () => performance.now() } = {},
) {
  const activeRequests = new Map();
  let currentRun = null;

  const includeInCurrentRun = (row, preexisting) => {
    if (!currentRun || currentRun.included.has(row)) return;
    currentRun.included.add(row);
    currentRun.rows.push({ row, preexisting });
  };

  const finishRequest = (request, failure = null) => {
    const row = activeRequests.get(request);
    if (!row || row.endedAt !== null) return;
    row.endedAt = now();
    row.failure = failure;
    activeRequests.delete(request);
  };

  const onRequest = (request) => {
    const row = {
      url: request.url(),
      method: request.method(),
      resourceType: request.resourceType(),
      startedAt: now(),
      endedAt: null,
      status: null,
      failure: null,
    };
    activeRequests.set(request, row);
    includeInCurrentRun(row, false);
  };

  const onResponse = (response) => {
    const request = response.request();
    const row = activeRequests.get(request);
    if (!row) return;
    row.status = response.status();
    void response
      .finished()
      .catch(() => undefined)
      .finally(() => finishRequest(request));
  };

  const onRequestFailed = (request) => {
    finishRequest(request, request.failure()?.errorText || "request failed");
  };

  page.on("request", onRequest);
  page.on("response", onResponse);
  page.on("requestfailed", onRequestFailed);

  return {
    beginRun() {
      assert.equal(currentRun, null, "A performance run is already active");
      const run = {
        startedAt: now(),
        rows: [],
        included: new Set(),
      };
      currentRun = run;
      for (const row of activeRequests.values()) {
        includeInCurrentRun(row, true);
      }
      return run;
    },
    endRun(run, requestFilter) {
      assert.equal(currentRun, run, "Performance run token does not match");
      const endedAt = now();
      currentRun = null;
      const rows = run.rows.map(({ row, preexisting }) => {
        const requestEndedAt = row.endedAt ?? endedAt;
        return {
          url: sanitizeDiagnosticUrl(row.url),
          method: row.method,
          resourceType: row.resourceType,
          status: row.status,
          failure: row.failure,
          preexisting,
          pending: row.endedAt === null,
          startOffsetMs: roundMs(row.startedAt - run.startedAt),
          durationMs:
            row.endedAt === null ? null : roundMs(row.endedAt - row.startedAt),
          observedMs: roundMs(
            Math.max(
              0,
              Math.min(requestEndedAt, endedAt) -
                Math.max(row.startedAt, run.startedAt),
            ),
          ),
        };
      });
      return typeof requestFilter === "function"
        ? rows.filter(requestFilter)
        : rows;
    },
    dispose() {
      page.off("request", onRequest);
      page.off("response", onResponse);
      page.off("requestfailed", onRequestFailed);
    },
  };
}

function decodeJwtPayload(token) {
  const payload = token.split(".")[1];
  assert(payload, "Access token does not contain a JWT payload");
  return JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
}

function hashScope(value) {
  let hash = 2166136261;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= value.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return (hash >>> 0).toString(16).padStart(8, "0");
}

async function login(authentication) {
  if (!authentication) return null;
  const backendOrigin = new URL(authentication.backendUrl).origin;
  const loginUrl = new URL(
    authentication.loginPath || "/api/auth/login",
    backendOrigin,
  );
  const response = await fetch(loginUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      email: authentication.email,
      password: authentication.password,
    }),
  });
  assert.equal(
    response.ok,
    true,
    `Performance probe login failed (${response.status})`,
  );
  const tokens = await response.json();
  assert.equal(
    typeof tokens.access_token,
    "string",
    "Performance probe login did not return an access token",
  );
  const payload = decodeJwtPayload(tokens.access_token);
  const userKey = String(
    payload.sub || payload.email || payload.username || "",
  );
  assert(userKey, "Access token does not contain a stable user scope");
  const accountId = authentication.accountId || "desktop-route-performance";
  return {
    accountId,
    backendOrigin,
    email: authentication.email,
    scopeHash: hashScope(`${backendOrigin}::${userKey}`),
    scope: createCacheScope(backendOrigin, accountId),
    tokens,
  };
}

async function installSession(page, session) {
  if (!session) return null;
  const tokenExpiry =
    Date.now() + Number(session.tokens.expires_in || 3600) * 1000;
  await page.evaluate(
    ({ accountId, backendOrigin, email, tokenExpiry, tokens }) => {
      const now = new Date().toISOString();
      localStorage.setItem(
        "auth_account_registry_v1",
        JSON.stringify({
          version: 1,
          activeAccountId: accountId,
          accounts: [
            {
              id: accountId,
              email,
              backendBaseUrl: backendOrigin,
              status: "active",
              createdAt: now,
              lastUsedAt: now,
            },
          ],
          tokensByAccountId: {
            [accountId]: {
              accessToken: tokens.access_token,
              refreshToken: tokens.refresh_token,
              tokenExpiry,
            },
          },
          migratedLegacy: true,
        }),
      );
      localStorage.setItem("access_token", tokens.access_token);
      localStorage.setItem("token_expiry", String(tokenExpiry));
      if (tokens.refresh_token) {
        localStorage.setItem("refresh_token", tokens.refresh_token);
      }
    },
    { ...session, tokenExpiry },
  );
  return {
    accountId: session.accountId,
    backendOrigin: session.backendOrigin,
    scopeHash: session.scopeHash,
    scope: session.scope,
  };
}

async function installDesktopSettings(page, settings) {
  if (!settings) return;
  const saved = await page.evaluate(async (value) => {
    localStorage.setItem("user_settings", JSON.stringify(value));
    return window.noQuitLingoDesktop?.saveSettingsSnapshot?.(value) ?? false;
  }, settings);
  assert.equal(saved, true, "Desktop performance settings were not saved");
}

function validateRelativeAppDataPath(relativePath) {
  const normalized = String(relativePath).replace(/\\/g, "/");
  assert(
    normalized && !isAbsolute(normalized),
    "App-data path must be relative",
  );
  assert(
    !normalized.split("/").includes(".."),
    "App-data path must stay inside the isolated app-data directory",
  );
  return normalized;
}

async function writeAppDataJson(page, relativePath, value) {
  const normalized = validateRelativeAppDataPath(relativePath);
  const written = await page.evaluate(
    async ({ content, relativePath: targetRelativePath }) => {
      const desktop = window.noQuitLingoDesktop;
      const appData = await desktop?.getSystemPath?.("appData");
      if (!desktop?.writeTextFile || !appData) return false;
      const separator = appData.includes("\\") ? "\\" : "/";
      const target = [
        appData.replace(/[\\/]+$/, ""),
        ...targetRelativePath.split("/"),
      ].join(separator);
      return desktop.writeTextFile({ filePath: target, content });
    },
    { content: JSON.stringify(value, null, 2), relativePath: normalized },
  );
  assert.equal(
    written,
    true,
    `Unable to write isolated app-data file: ${normalized}`,
  );
}

async function printDesktopLog(userDataDir) {
  const logPath = join(userDataDir, "logs", "desktop-main.log");
  if (!existsSync(logPath)) return;
  const redacted = sanitizeDiagnosticText(readFileSync(logPath, "utf8"));
  process.stderr.write("--- desktop route performance log ---\n");
  process.stderr.write(redacted);
  process.stderr.write("--- end desktop route performance log ---\n");
}

function validateScenario(scenario) {
  assert(
    scenario && typeof scenario === "object",
    "Scenario must export an object",
  );
  assert.equal(typeof scenario.name, "string", "Scenario name is required");
  assert.equal(typeof scenario.appUrl, "string", "Scenario appUrl is required");
  assert(
    Array.isArray(scenario.measurements) && scenario.measurements.length > 0,
    "Scenario must define at least one measurement",
  );
  for (const measurement of scenario.measurements) {
    assert.equal(
      typeof measurement.name,
      "string",
      "Measurement name is required",
    );
    assert.equal(
      typeof measurement.start,
      "function",
      "Measurement start is required",
    );
    assert.equal(
      typeof measurement.waitUntil,
      "function",
      "Measurement waitUntil is required",
    );
    const runs = Number(measurement.runs ?? 1);
    assert(
      Number.isInteger(runs) && runs > 0,
      `${measurement.name} runs must be a positive integer`,
    );
    if (measurement.budgetMs !== undefined && measurement.budgetMs !== null) {
      const budgetMs = Number(measurement.budgetMs);
      assert(
        Number.isFinite(budgetMs) && budgetMs >= 0,
        `${measurement.name} budgetMs must be a non-negative number`,
      );
    }
  }
}

export async function runDesktopRoutePerformanceProbe(scenario) {
  validateScenario(scenario);
  const mainEntry = scenario.mainEntry
    ? resolve(scenario.mainEntry)
    : defaultMainEntry;
  assert(existsSync(mainEntry), `Desktop main entry is missing: ${mainEntry}`);

  const session = await login(scenario.authentication);
  const userDataDir = mkdtempSync(
    join(tmpdir(), `noquitlingo-route-perf-${scenario.name}-`),
  );
  const appDataDir = join(userDataDir, "app-data");
  let electronApp;
  let timeline;
  let runError;

  try {
    electronApp = await electron.launch({
      args: [
        ...getElectronTestSandboxArgs(),
        "--disable-gpu",
        "--disable-gpu-compositing",
        "--disable-software-rasterizer",
        "--disable-dev-shm-usage",
        `--user-data-dir=${userDataDir}`,
        mainEntry,
      ],
      env: {
        ...process.env,
        NOQUITLINGO_DESKTOP_BACKEND_MODE: "off",
        NOQUITLINGO_DESKTOP_DICTIONARY_MODE: "off",
        NOQUITLINGO_DESKTOP_AUTO_UPDATE: "false",
        NOQUITLINGO_DESKTOP_TRAY: "false",
        NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
        NOQUITLINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
        ...scenario.launchEnv,
        NOQUITLINGO_DESKTOP_WEB_URL: scenario.appUrl,
        NOQUITLINGO_DESKTOP_APP_DATA_DIR: appDataDir,
        NOQUITLINGO_DESKTOP_USER_DATA_DIR: userDataDir,
      },
    });

    const page = await electronApp.firstWindow();
    await page.waitForLoadState("domcontentloaded", {
      timeout: scenario.timeoutMs || 30_000,
    });
    timeline = createRequestTimeline(page);

    const runtime = await page.evaluate(async () => ({
      info: await window.noQuitLingoDesktop?.getRuntimeInfo?.(),
      appData: await window.noQuitLingoDesktop?.getSystemPath?.("appData"),
    }));
    assert(runtime.info, "Desktop runtime info is unavailable");
    assert(runtime.appData, "Desktop app-data path is unavailable");
    assert.equal(runtime.info.appUrl, scenario.appUrl);
    assert.equal(
      resolve(runtime.appData).toLowerCase(),
      resolve(appDataDir).toLowerCase(),
      "Desktop app-data isolation is not active",
    );

    const installedSession = await installSession(page, session);
    await installDesktopSettings(page, scenario.desktopSettings);

    const context = {
      page,
      session: installedSession,
      setLocalStorageJson: async (entries) => {
        await page.evaluate((values) => {
          for (const [key, value] of Object.entries(values)) {
            localStorage.setItem(key, JSON.stringify(value));
          }
        }, entries);
      },
      writeAppDataJson: (relativePath, value) =>
        writeAppDataJson(page, relativePath, value),
    };
    await scenario.prepare?.(context);

    const measurements = [];
    for (const measurement of scenario.measurements) {
      const runs = [];
      const runCount = Number(measurement.runs ?? 1);
      const budgetMs =
        measurement.budgetMs !== undefined &&
        measurement.budgetMs !== null &&
        Number.isFinite(Number(measurement.budgetMs))
          ? Number(measurement.budgetMs)
          : null;
      const enforceBudget =
        measurement.enforceBudget ?? scenario.enforceBudget ?? false;

      for (let runIndex = 0; runIndex < runCount; runIndex += 1) {
        const runContext = { ...context, runIndex };
        await measurement.beforeEach?.(runContext);
        const capture = timeline.beginRun();
        let readyAt;
        try {
          await measurement.start(runContext);
          await measurement.waitUntil(runContext);
          readyAt = performance.now();
          const afterReadyMs = Number(measurement.afterReadyMs ?? 100);
          if (afterReadyMs > 0) {
            await page.waitForTimeout(afterReadyMs);
          }
        } catch (error) {
          timeline.endRun(capture, scenario.requestFilter);
          throw error;
        }

        const durationMs = roundMs(readyAt - capture.startedAt);
        runs.push({
          run: runIndex + 1,
          durationMs,
          withinBudget: budgetMs === null || durationMs <= budgetMs,
          requests: timeline.endRun(capture, scenario.requestFilter),
        });
      }

      const withinBudget = runs.every((run) => run.withinBudget);
      measurements.push({
        name: measurement.name,
        budgetMs,
        enforceBudget,
        withinBudget,
        summary: summarizeDurations(runs.map((run) => run.durationMs)),
        runs,
      });
    }

    return {
      schemaVersion: 1,
      name: scenario.name,
      generatedAt: new Date().toISOString(),
      appUrl: sanitizeDiagnosticUrl(scenario.appUrl),
      backendOrigin: installedSession?.backendOrigin || null,
      runtime: {
        backendMode: runtime.info.backendMode,
        platform: runtime.info.platform,
      },
      passed: measurements.every(
        (measurement) => !measurement.enforceBudget || measurement.withinBudget,
      ),
      measurements,
    };
  } catch (error) {
    runError = error;
    throw error;
  } finally {
    timeline?.dispose();
    if (runError) await printDesktopLog(userDataDir);
    await electronApp?.close().catch(() => undefined);
    rmSync(userDataDir, { recursive: true, force: true });
  }
}
