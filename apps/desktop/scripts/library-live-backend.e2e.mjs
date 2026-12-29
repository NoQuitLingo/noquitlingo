import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import { getElectronTestSandboxArgs } from "./electron-runtime-lib.mjs";

const HOST = "127.0.0.1";
const PORT = Number(process.env.NOQUITLINGO_LIBRARY_E2E_WEB_PORT ?? "4187");
const BASE_URL = `http://${HOST}:${PORT}`;
const backendOrigin = process.env.NOQUITLINGO_LIBRARY_E2E_BACKEND_URL;
const email = process.env.NOQUITLINGO_LIBRARY_E2E_EMAIL;
const password = process.env.NOQUITLINGO_LIBRARY_E2E_PASSWORD;

assert(backendOrigin, "NOQUITLINGO_LIBRARY_E2E_BACKEND_URL is required");
assert(email, "NOQUITLINGO_LIBRARY_E2E_EMAIL is required");
assert(password, "NOQUITLINGO_LIBRARY_E2E_PASSWORD is required");
assert(
  Number.isInteger(PORT) && PORT > 0 && PORT <= 65_535,
  "NOQUITLINGO_LIBRARY_E2E_WEB_PORT must be a valid TCP port",
);

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const desktopRoot = join(__dirname, "..");
const workspaceRoot = resolve(desktopRoot, "..", "..");
const mainEntry = join(desktopRoot, "out", "main", "index.js");

const delay = (milliseconds) =>
  new Promise((resolveDelay) => setTimeout(resolveDelay, milliseconds));

function appendBoundedLog(current, chunk) {
  const combined = `${current}${String(chunk)}`;
  return combined.length > 12_000 ? combined.slice(-12_000) : combined;
}

async function stopProcessTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;

  if (process.platform === "win32") {
    const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
      windowsHide: true,
      stdio: "ignore",
    });
    await once(killer, "close").catch(() => undefined);
    return;
  }

  child.kill("SIGTERM");
  await Promise.race([once(child, "close"), delay(5_000)]).catch(
    () => undefined,
  );
  if (child.exitCode === null && child.signalCode === null) {
    child.kill("SIGKILL");
    await once(child, "close").catch(() => undefined);
  }
}

async function waitForWebServer(child, readSpawnError) {
  const deadline = Date.now() + 60_000;
  let lastError = "Vite did not respond";
  while (Date.now() < deadline) {
    const spawnError = readSpawnError();
    if (spawnError) throw spawnError;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Vite exited before readiness (code=${child.exitCode}, signal=${child.signalCode})`,
      );
    }
    try {
      const response = await fetch(`${BASE_URL}/login`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) return;
      lastError = `HTTP ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(250);
  }
  throw new Error(`Timed out waiting for Vite: ${lastError}`);
}

async function fetchJson(path, init = {}) {
  const response = await fetch(new URL(path, backendOrigin), {
    ...init,
    signal: AbortSignal.timeout(30_000),
  });
  assert(
    response.ok,
    `${init.method ?? "GET"} ${path} returned HTTP ${response.status}`,
  );
  return response.json();
}

async function loadLiveAccount() {
  const auth = await fetchJson("/api/auth/login", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email, password }),
  });
  assert(
    auth.access_token,
    "Real backend login did not return an access token",
  );

  const library = await fetchJson(
    "/api/content/audiobook/library?limit=200&offset=0",
    { headers: { Authorization: `Bearer ${auth.access_token}` } },
  );
  const rssBooks = library.items.filter(
    (item) => item.source_kind === "rss" && item.subscribed === true,
  );
  assert(
    rssBooks.length > 0,
    "The live account must contain a subscribed RSS audiobook",
  );
  return { auth, rssBook: rssBooks[0] };
}

function childEnvironment() {
  // Only this runner handles credentials; children use the normal login UI.
  const environment = { ...process.env };
  delete environment.NOQUITLINGO_LIBRARY_E2E_EMAIL;
  delete environment.NOQUITLINGO_LIBRARY_E2E_PASSWORD;
  return environment;
}

function startVite() {
  const pnpmCli = process.env.npm_execpath;
  const pnpmArguments = [
    "--filter",
    "@noquitlingo/web",
    "exec",
    "vite",
    "--host",
    HOST,
    "--port",
    String(PORT),
    "--strictPort",
  ];
  const command = pnpmCli
    ? { executable: process.execPath, arguments: [pnpmCli, ...pnpmArguments] }
    : process.platform === "win32"
      ? {
          executable: process.env.ComSpec ?? "cmd.exe",
          arguments: ["/d", "/s", "/c", `pnpm ${pnpmArguments.join(" ")}`],
        }
      : { executable: "pnpm", arguments: pnpmArguments };

  let stdout = "";
  let stderr = "";
  let spawnError = null;
  const child = spawn(command.executable, command.arguments, {
    cwd: workspaceRoot,
    env: {
      ...childEnvironment(),
      VITE_API_TARGET: backendOrigin,
    },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk) => {
    stdout = appendBoundedLog(stdout, chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr = appendBoundedLog(stderr, chunk);
  });
  child.once("error", (error) => {
    spawnError = error;
  });
  return {
    child,
    readLogs: () => ({ stdout, stderr }),
    readSpawnError: () => spawnError,
  };
}

async function openHomeCategory(page, categoryId, expectedPath) {
  await page.goto(`${BASE_URL}/nav`, { waitUntil: "domcontentloaded" });
  await page.waitForURL((url) => url.pathname === "/nav");
  const rail = page.getByTestId(`collection-strip-rail-${categoryId}`);
  await rail.waitFor({ state: "visible", timeout: 30_000 });
  const section = rail.locator("xpath=ancestor::section[1]");
  await section.getByRole("button").first().click();
  await page.waitForURL((url) => url.pathname === expectedPath, {
    timeout: 30_000,
  });
}

async function run() {
  const { rssBook } = await loadLiveAccount();
  const vite = startVite();
  const userDataDir = mkdtempSync(join(tmpdir(), "noquitlingo-library-e2e-"));
  let electronApp;
  let page;
  let runError;

  try {
    await waitForWebServer(vite.child, vite.readSpawnError);
    electronApp = await electron.launch({
      chromiumSandbox: true,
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
        ...childEnvironment(),
        NOQUITLINGO_DESKTOP_WEB_URL: BASE_URL,
        NOQUITLINGO_DESKTOP_BACKEND_MODE: "off",
        NOQUITLINGO_DESKTOP_DICTIONARY_MODE: "off",
        NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
        NOQUITLINGO_DESKTOP_AUTO_UPDATE: "false",
        NOQUITLINGO_DESKTOP_TRAY: "false",
        NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
        NOQUITLINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
        NOQUITLINGO_DESKTOP_APP_DATA_DIR: userDataDir,
        NOQUITLINGO_DESKTOP_USER_DATA_DIR: userDataDir,
      },
    });

    page = await electronApp.firstWindow();
    page.setDefaultTimeout(30_000);
    const audiobookStatuses = [];
    page.on("response", (response) => {
      if (
        new URL(response.url()).pathname === "/api/content/audiobook/library"
      ) {
        audiobookStatuses.push(response.status());
      }
    });

    const configured = await page.evaluate(async () => {
      const shell = window.noQuitLingoDesktop;
      if (!shell?.saveSettingsSnapshot || !shell.getRuntimeInfo) return false;
      const settings = {
        desktopRuntimeMode: "cloud",
        backendBaseUrl: "",
        backendOverrideEnabled: false,
        cloudSyncEnabled: true,
        localMergeRequired: false,
      };
      const saved = await shell.saveSettingsSnapshot(settings);
      localStorage.setItem("user_settings", JSON.stringify(settings));
      return saved === true;
    });

    assert.equal(
      configured,
      true,
      "The real-backend journey must configure the Electron cloud runtime",
    );

    // Admit the account through the actual login owner, not injected tokens.
    await page.goto(`${BASE_URL}/login`, { waitUntil: "domcontentloaded" });
    await page
      .getByRole("button", { name: "Sign in with email", exact: true })
      .click();
    await page.locator('input[type="email"]').fill(email);
    await page.locator('input[type="password"]').fill(password);
    await page.getByRole("button", { name: /^Sign in$/i }).click();
    await page.waitForURL((url) => url.pathname === "/nav");

    // Comics is opt-in on a fresh device. Exercise its real setting before
    // requiring the fourth Home destination and category link.
    await page.goto(`${BASE_URL}/settings`, { waitUntil: "domcontentloaded" });
    const beta = page.getByRole("button", {
      name: "Beta features",
      exact: true,
    });
    await beta.waitFor({ state: "visible" });
    // Local dev servers group Comics and Live Assistant under a disclosure.
    const expanded = await beta.getAttribute("aria-expanded");
    if (expanded === "false") await beta.click();
    const toggle =
      expanded === null
        ? beta
        : page.getByRole("button", { name: "Comics", exact: true });
    if ((await toggle.getAttribute("aria-pressed")) !== "true")
      await toggle.click();
    assert.equal(await toggle.getAttribute("aria-pressed"), "true");

    const processInfo = await electronApp.evaluate(({ BrowserWindow }) => ({
      arguments: process.argv,
      sandbox:
        BrowserWindow.getAllWindows()[0].webContents.getLastWebPreferences()
          .sandbox,
    }));
    assert.equal(processInfo.sandbox, true);
    assert(
      !processInfo.arguments.some((argument) => argument === "--no-sandbox"),
    );

    const homeDestinations = [
      ["reading", "/library"],
      ["audiobook", "/audiobook"],
      ["podcast", "/podcast"],
      ["visual-reading", "/comic"],
    ];
    for (const [categoryId, expectedPath] of homeDestinations) {
      await openHomeCategory(page, categoryId, expectedPath);
      if (categoryId === "podcast") {
        assert.equal(
          await page.getByTestId("library-category-nav").count(),
          0,
          "Podcasts owns a separate top-level destination, not a Library category",
        );
      }
    }

    await page.goto(`${BASE_URL}/audiobook`, {
      waitUntil: "domcontentloaded",
    });
    await page.waitForURL((url) => url.pathname === "/audiobook");
    await page.getByText(rssBook.title, { exact: true }).first().waitFor({
      state: "visible",
      timeout: 30_000,
    });

    const categoryNav = page.getByTestId("library-category-nav");
    await categoryNav.waitFor({ state: "visible" });
    const categoryPaths = await categoryNav
      .locator("a")
      .evaluateAll((links) => links.map((link) => new URL(link.href).pathname));
    assert.deepEqual(categoryPaths, ["/library", "/audiobook", "/comic"]);
    assert.equal(
      await categoryNav
        .locator('a[href="/audiobook"]')
        .getAttribute("aria-current"),
      "page",
      "Audiobooks must be the active Library category",
    );

    await categoryNav.locator('a[href="/library"]').click();
    await page.waitForURL((url) => url.pathname === "/library");
    await page
      .getByTestId("library-category-nav")
      .locator('a[href="/library"][aria-current="page"]')
      .waitFor({ state: "visible" });

    await page
      .getByTestId("library-category-nav")
      .locator('a[href="/audiobook"]')
      .click();
    await page.waitForURL((url) => url.pathname === "/audiobook");
    await page
      .getByTestId("library-category-nav")
      .locator('a[href="/audiobook"][aria-current="page"]')
      .waitFor({ state: "visible" });
    await page.getByText(rssBook.title, { exact: true }).first().waitFor();
    assert(
      audiobookStatuses.some((status) => status === 200),
      "The Electron renderer must load the audiobook library from the real backend",
    );

    process.stdout.write(
      "Desktop Library real-backend E2E passed: Home routes to four domain hubs and the subscribed RSS audiobook is visible.\n",
    );
  } catch (error) {
    runError = error;
    if (page) {
      const diagnostics = await page
        .evaluate(() => ({
          bodyText: document.body.innerText.slice(0, 1_500),
          pathname: window.location.pathname,
          title: document.title,
        }))
        .catch(() => null);
      if (diagnostics) {
        process.stderr.write(
          `--- Renderer diagnostics ---\n${JSON.stringify(diagnostics, null, 2)}\n`,
        );
      }
    }
    throw error;
  } finally {
    if (electronApp) await electronApp.close().catch(() => undefined);
    await stopProcessTree(vite.child);
    rmSync(userDataDir, { force: true, recursive: true });
    if (runError) {
      const logs = vite.readLogs();
      process.stderr.write(`--- Vite stdout ---\n${logs.stdout.trim()}\n`);
      process.stderr.write(`--- Vite stderr ---\n${logs.stderr.trim()}\n`);
    }
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
