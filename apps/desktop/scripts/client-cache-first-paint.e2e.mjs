import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { DatabaseSync } from "node:sqlite";
import { dirname, resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron, expect } from "@playwright/test";
import { getElectronTestSandboxArgs } from "./electron-runtime-lib.mjs";
import {
  desktopFixtureNetworkArgs,
  restrictDesktopFixtureNetwork,
  startCacheFirstPaintFixture,
} from "../../../scripts/testing/cache-first-paint-fixture.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const natural = process.env.NOQUITLINGO_CACHE_E2E_POPULATION === "natural";
const ageMs = Number(process.env.NOQUITLINGO_CACHE_E2E_AGE_MS ?? 61_100);
assert(Number.isInteger(ageMs) && ageMs >= 0 && ageMs <= 120_000);
const opportunityMs = Number(
  process.env.NOQUITLINGO_CACHE_E2E_OPPORTUNITY_MS ?? 5000,
);
assert(
  Number.isInteger(opportunityMs) &&
    opportunityMs >= 0 &&
    opportunityMs <= 30_000,
);
const executablePath = process.env.NOQUITLINGO_CACHE_E2E_EXECUTABLE;
const fixture = await startCacheFirstPaintFixture({
  webRoot: join(root, "apps/web/dist"),
});
const profile = await mkdtemp(join(tmpdir(), "noquitlingo-cache-first-paint-"));
const output =
  process.env.NOQUITLINGO_CACHE_E2E_OUTPUT ??
  join(root, ".local/cache-first-paint/desktop-e2e.json");
const errors = [];
const observations = [];
let app;
let failure;
let accountIdentity;
const waitUrl = `${fixture.baseUrl}/__cache_fixture_wait__`;
async function launch() {
  app = await electron.launch({
    chromiumSandbox: true,
    ...(executablePath ? { executablePath } : {}),
    args: [
      ...getElectronTestSandboxArgs(),
      ...desktopFixtureNetworkArgs,
      `--user-data-dir=${profile}`,
      ...(executablePath ? [] : [join(root, "apps/desktop/out/main/index.js")]),
    ],
    env: {
      ...process.env,
      NOQUITLINGO_DESKTOP_WEB_URL: waitUrl,
      NOQUITLINGO_DESKTOP_BACKEND_HEALTH_URL: `${fixture.baseUrl}/readyz`,
      NOQUITLINGO_DESKTOP_BACKEND_MODE: "off",
      NOQUITLINGO_DESKTOP_DICTIONARY_MODE: "off",
      NOQUITLINGO_DESKTOP_AUTO_UPDATE: "false",
      NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
      NOQUITLINGO_DESKTOP_TRAY: "false",
      NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
      NOQUITLINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
      NOQUITLINGO_DESKTOP_APP_DATA_DIR: profile,
      NOQUITLINGO_DESKTOP_USER_DATA_DIR: profile,
    },
  });
  const page = await app.firstWindow();
  await restrictDesktopFixtureNetwork(app, fixture.baseUrl);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.locator("#fixture-ready").waitFor();
  assert.equal(
    await page.evaluate(
      async () => (await window.noQuitLingoDesktop.getRuntimeInfo()).appUrl,
    ),
    waitUrl,
  );
  if (accountIdentity) {
    const sameAccount = await page.evaluate(
      (identity) =>
        JSON.parse(localStorage.getItem("auth_account_registry_v1") ?? "null")
          ?.activeAccountId === identity,
      accountIdentity,
    );
    observations.push({
      scenario: "auth-fixture-identity-on-restart",
      sameAccount,
    });
    assert(
      sameAccount,
      "Verified account identity must survive before testing cache restoration",
    );
    return page;
  }
  await page.evaluate(async (token) => {
    const settings = {
      desktopRuntimeMode: "cloud",
      backendBaseUrl: "",
      backendOverrideEnabled: false,
      cloudSyncEnabled: true,
      localMergeRequired: false,
    };
    await window.noQuitLingoDesktop.saveSettingsSnapshot(settings);
    localStorage.setItem("user_settings", JSON.stringify(settings));
    localStorage.setItem("access_token", token);
    localStorage.setItem("token_expiry", String(Date.now() + 3600000));
    const id = "cache-qualification-account";
    const timestamp = new Date().toISOString();
    localStorage.setItem(
      "auth_account_registry_v1",
      JSON.stringify({
        version: 1,
        migratedLegacy: true,
        activeAccountId: id,
        accounts: [
          {
            id,
            email: "cache-fixture@example.test",
            backendBaseUrl: location.origin,
            status: "active",
            createdAt: timestamp,
            lastUsedAt: timestamp,
          },
        ],
        tokensByAccountId: {
          [id]: { accessToken: token, tokenExpiry: Date.now() + 3600000 },
        },
      }),
    );
  }, fixture.token);
  accountIdentity = "cache-qualification-account";
  return page;
}
try {
  if (!natural) {
    fixture.hold("directory");
    fixture.hold("covers");
    // Keep the feed checkpoint cold even if the first process finishes its
    // other background work before it closes. It marks the restart sweep.
    fixture.hold("feeds");
  }
  let page = await launch();
  if (natural) {
    // Establish durable authentication only, before the SPA or any cache resource
    // has run. Otherwise early termination tests legacy-profile migration/Chromium
    // localStorage flushing instead of the pre-existing-account cache contract.
    await app.close();
    app = undefined;
    page = await launch();
  }
  const start = Date.now();
  if (natural) {
    await page.goto(`${fixture.baseUrl}/nav`);
    await expect(
      page.getByText("Cached Resume Book", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByText("Cached Shelf Book", { exact: true }).first(),
    ).toBeVisible();
    await page.getByRole("button", { name: "Library", exact: true }).click();
  } else await page.goto(`${fixture.baseUrl}/library`);
  const book = () =>
    page.getByRole("button", {
      name: "Open Cached Library Book details",
      exact: true,
    });
  await expect(book()).toBeVisible();
  await book().click();
  await expect(
    page.getByRole("heading", { name: "Study Modes" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Back to Library", exact: true })
    .click();
  await expect(book()).toBeVisible();
  observations.push({
    scenario: natural
      ? "natural-home-books-details"
      : "cold-books-pending-directory-and-cover",
    metadataAndActionMs: Date.now() - start,
  });
  accountIdentity = await page.evaluate(
    () =>
      JSON.parse(localStorage.getItem("auth_account_registry_v1") ?? "null")
        ?.activeAccountId,
  );
  assert(accountIdentity, "Verified fixture account identity is required");
  const scope = JSON.stringify([fixture.baseUrl, accountIdentity]);
  fixture.release("directory");
  if (!natural)
    await expect
      .poll(async () =>
        page.evaluate(
          (ownerScope) =>
            window.noQuitLingoDesktop.localData.checkpoint(
              ownerScope,
              "library:directory",
            ),
          scope,
        ),
      )
      .toMatchObject({ coverage: "complete" });
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await expect(
    page.getByText("Cached Shelf Book", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Cached Resume Book", { exact: true }).first(),
  ).toBeVisible();
  if (!natural)
    await expect
      .poll(async () =>
        page.evaluate(
          async (ownerScope) =>
            (
              await window.noQuitLingoDesktop.localData.query(ownerScope, {
                collection: "resource-snapshots",
                parent: "navigation",
                limit: 20,
              })
            ).records.length,
          scope,
        ),
      )
      .toBeGreaterThanOrEqual(2);
  if (!natural)
    observations.push({ scenario: "home-persisted-through-real-sqlite-ipc" });
  // The test-owned wait document is outside the SPA. Do not let the production
  // service worker replace it with its navigation fallback on the next launch.
  // This touches only this isolated origin's shell registration, not SQLite.
  await page.evaluate(async () => {
    for (const registration of await navigator.serviceWorker.getRegistrations())
      await registration.unregister();
  });
  if (natural) {
    const windowStarted = Date.now();
    await new Promise((done) => setTimeout(done, opportunityMs));
    // Abrupt termination, not Electron's graceful shutdown/flush path.
    const child = app.process();
    const closed = new Promise((done) => child.once("exit", done));
    if (process.platform === "win32")
      await promisify(execFile)("taskkill", [
        "/pid",
        String(child.pid),
        "/T",
        "/F",
      ]);
    else child.kill("SIGKILL");
    await closed;
    const disk = new DatabaseSync(join(profile, "cache/client-read.sqlite"), {
      readOnly: true,
    });
    try {
      observations.push({
        scenario: "post-termination-readonly-checkpoint",
        rows: disk
          .prepare(
            "SELECT representation, count(*) AS entries FROM cache_entries GROUP BY representation",
          )
          .all(),
      });
    } finally {
      disk.close();
    }
    observations.push({
      scenario: "natural-population-cutoff",
      opportunityMs,
      observedWindowMs: Date.now() - windowStarted,
    });
  } else await app.close();
  app = undefined;
  // Use real time on both sides of IPC, not renderer-only clock travel that
  // violates the cache's main-process timestamp contract.
  await new Promise((done) => setTimeout(done, ageMs));
  fixture.hold("home");
  fixture.hold("directory");
  fixture.hold("pages");
  fixture.release("feeds");
  const restartRequestIndex = fixture.requests.length;
  page = await launch();
  const restartStart = Date.now();
  await page.goto(`${fixture.baseUrl}/nav`);
  await expect(
    page.getByText("Cached Shelf Book", { exact: true }).first(),
  ).toBeVisible();
  await expect(
    page.getByText("Cached Resume Book", { exact: true }).first(),
  ).toBeVisible();
  observations.push({
    scenario: "process-restart-sqlite-home-before-validation",
    metadataMs: Date.now() - restartStart,
  });
  await page.getByRole("button", { name: "Library", exact: true }).click();
  await expect(book()).toBeVisible();
  await book().click();
  await expect(
    page.getByRole("heading", { name: "Study Modes" }),
  ).toBeVisible();
  observations.push({
    scenario: "process-restart-sqlite-books-before-json-and-artwork",
  });
  // Natural population ends at restored actionable metadata. Prepared-cache
  // coverage separately owns stale validation and authoritative denial.
  if (!natural) {
    await page.getByRole("button", { name: "Home", exact: true }).click();
    fixture.state.label = "Updated";
    fixture.release("home");
    await expect(
      page.getByText("Updated Shelf Book", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByText("Updated Resume Book", { exact: true }).first(),
    ).toBeVisible();
    // Wait for this launch's scheduled preparation before triggering denial.
    // The subsequent three-second assertion still counts every API request.
    await expect
      .poll(() => fixture.requests.slice(restartRequestIndex), {
        timeout: 12_000,
        message: "background preparation before Home denial",
      })
      .toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            method: "GET",
            path: "/api/podcast-review/local/prepare/new",
          }),
          expect.objectContaining({
            method: "GET",
            path: "/api/podcast/feeds",
          }),
        ]),
      );
    fixture.state.denied = true;
    await page.getByRole("button", { name: "Home", exact: true }).click();
    await expect(
      page.getByText("Updated Shelf Book", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByText("Updated Resume Book", { exact: true }),
    ).toHaveCount(0);
    await expect(
      page.getByRole("button", { name: "Try again", exact: true }),
    ).toBeVisible();
    const deniedReadCount = fixture.requests.length;
    await new Promise((done) => setTimeout(done, 3000));
    assert.equal(
      fixture.requests.length,
      deniedReadCount,
      "no denial retry loop or hidden post-ready fan-out",
    );
    observations.push({
      scenario: "terminal-denial-withdrawal-and-three-second-observation",
    });
    fixture.state.denied = false;
    await page.getByRole("button", { name: "Try again", exact: true }).click();
    await expect(
      page.getByText("Updated Shelf Book", { exact: true }).first(),
    ).toBeVisible();
    await expect(
      page.getByText("Updated Resume Book", { exact: true }).first(),
    ).toBeVisible();
    observations.push({ scenario: "explicit-retry-readmits-validated-home" });
  }
  assert.deepEqual(fixture.unexpected, []);
  assert.deepEqual(errors, []);
} catch (error) {
  failure = error;
  try {
    const page = app.windows()[0];
    const runtime = await page.evaluate(() =>
      window.noQuitLingoDesktop.getRuntimeInfo(),
    );
    console.error(await readFile(runtime.logPath, "utf8"));
  } catch {}
} finally {
  await mkdir(dirname(output), { recursive: true });
  await writeFile(
    output,
    JSON.stringify(
      {
        runtime: executablePath
          ? "Packaged Electron + externally served production Web + main-process SQLite"
          : "real Electron + production Web + main-process SQLite",
        population: natural
          ? "natural-no-preparation"
          : "prepared-retained-fixture",
        opportunityMs: natural ? opportunityMs : undefined,
        ageMs,
        passed: !failure,
        observations,
        unexpectedRoutes: fixture.unexpected,
        errors,
        requests: fixture.requests,
        failure: failure ? String(failure) : null,
        sqliteFailureCode: Number.isInteger(failure?.errcode)
          ? failure.errcode
          : null,
        // This profile contains only synthetic fixture data. Retain failed
        // database files for attribution instead of deleting the evidence.
        failureProfile: failure ? profile : undefined,
      },
      null,
      2,
    ),
  );
  await app?.close();
  await fixture.close();
  if (!failure)
    await rm(profile, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 200,
    });
}
if (failure) throw failure;
console.log(`Desktop cache first-paint E2E passed: ${output}`);
