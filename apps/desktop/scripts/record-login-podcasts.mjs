import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  getElectronTestSandboxArgs,
  inspectElectronRuntime,
} from "./electron-runtime-lib.mjs";

const webRoot = fileURLToPath(new URL("../../web/", import.meta.url));
const desktopMain = fileURLToPath(
  new URL("../out/main/index.js", import.meta.url),
);
const viewport = { width: 1280, height: 820 };
const mediaOptions = { encoding: "utf8", windowsHide: true, timeout: 30_000 };

function requiredEnvironment(name) {
  const value = process.env[name];
  assert(value?.trim(), `${name} is required`);
  return value;
}

function readBackendOrigin() {
  const value = requiredEnvironment("LL_DESKTOP_RECORDING_BACKEND_URL");
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(
      "LL_DESKTOP_RECORDING_BACKEND_URL must be a backend origin",
    );
  }
  const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname);
  assert(
    url.protocol === "https:" || (url.protocol === "http:" && loopback),
    "Use HTTPS for remote backends or HTTP for a loopback backend",
  );
  assert(
    !url.username &&
      !url.password &&
      url.pathname === "/" &&
      !url.search &&
      !url.hash,
    "Use a backend origin without credentials, a path, query, or fragment",
  );
  return url.origin;
}

function exportVideo(rawVideo, videoPath) {
  const pending = `${videoPath}.partial.mp4`;
  try {
    execFileSync(
      "ffmpeg",
      [
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-i",
        rawVideo,
        "-vf",
        "pad=ceil(iw/2)*2:ceil(ih/2)*2",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        "-movflags",
        "+faststart",
        pending,
      ],
      mediaOptions,
    );
    const probe = JSON.parse(
      execFileSync(
        "ffprobe",
        [
          "-v",
          "error",
          "-show_entries",
          "format=duration:stream=codec_name,width,height",
          "-of",
          "json",
          pending,
        ],
        mediaOptions,
      ),
    );
    const durationSeconds = Number(probe.format.duration);
    const { codec_name: codec, width, height } = probe.streams[0];
    assert(
      codec === "h264" && width > 0 && height > 0 && durationSeconds > 0,
      "Expected a playable H.264 recording",
    );
    execFileSync(
      "ffmpeg",
      [
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-i",
        pending,
        "-map",
        "0",
        "-f",
        "null",
        "-",
      ],
      mediaOptions,
    );
    renameSync(pending, videoPath);
    return { path: videoPath, durationSeconds, width, height, codec };
  } finally {
    rmSync(pending, { force: true });
  }
}

async function initializeCloudProfile(page, appOrigin) {
  await page.waitForURL((url) => url.origin === appOrigin);
  const runtime = await page.evaluate(async () => {
    const shell = window.lumoraDesktop;
    if (!shell?.getRuntimeInfo) return null;
    const info = await shell.getRuntimeInfo();
    const settings = {
      desktopRuntimeMode: "cloud",
      backendBaseUrl: "",
      backendOverrideEnabled: false,
      cloudSyncEnabled: true,
      localMergeRequired: false,
    };
    const saved = await shell.saveSettingsSnapshot(settings);
    localStorage.setItem("user_settings", JSON.stringify(settings));
    return { appUrl: info.appUrl, saved };
  });
  assert(
    runtime?.saved && new URL(runtime.appUrl).origin === appOrigin,
    "The isolated Electron renderer could not initialize cloud mode",
  );
}

async function recordLoginJourney({
  page,
  appOrigin,
  backendOrigin,
  email,
  password,
  rawVideo,
  check,
}) {
  await page.goto(`${appOrigin}/login`, { waitUntil: "domcontentloaded" });
  assert.equal(new URL(page.url()).origin, appOrigin);
  const username = page
    .locator('input[type="email"]')
    .filter({ visible: true })
    .first();
  const passwordField = page
    .locator('input[type="password"]')
    .filter({ visible: true })
    .first();
  const signIn = page
    .getByRole("button", { name: /^(Sign in|Log in|登录)$/i })
    .filter({ visible: true })
    .first();
  const styled = await signIn.evaluate((button) => {
    const size = button.getBoundingClientRect();
    return (
      getComputedStyle(button).display === "flex" &&
      size.width > 200 &&
      size.height >= 44
    );
  });
  assert(styled, "The login form is missing its layout styles");
  await page.addStyleTag({
    content: `
    input[type="email"], input[type="password"] { -webkit-text-security: disc !important; }
    [data-lumoralingo-account-details="true"] > span { filter: blur(8px); }
  `,
  });
  await username.fill(email);
  await passwordField.fill(password);
  assert.equal(
    await username.evaluate(
      (input) => getComputedStyle(input).webkitTextSecurity,
    ),
    "disc",
  );
  assert.equal(await passwordField.getAttribute("type"), "password");

  const checkVisibleText = async () => {
    const hidden = await page.evaluate(
      ({ email, password }) => {
        const text = document.body.innerText;
        return (
          !text.toLowerCase().includes(email.toLowerCase()) &&
          !text.includes(password)
        );
      },
      { email, password },
    );
    assert(hidden, "The renderer shows an unmasked credential");
  };
  await checkVisibleText();
  check("login-form-masked");
  await page.screencast.start({ path: rawVideo, size: viewport });
  try {
    check("recording-started");
    await page.screencast.showActions({
      cursor: "pointer",
      duration: 650,
      fontSize: 16,
      position: "bottom-right",
    });
    await delay(1100);
    const [login] = await Promise.all([
      page.waitForResponse((response) => {
        const url = new URL(response.url());
        return (
          url.origin === backendOrigin &&
          url.pathname === "/api/auth/login" &&
          response.request().method() === "POST"
        );
      }),
      signIn.click(),
    ]);
    check("login-response", { status: login.status() });
    assert(login.ok(), `Login returned HTTP ${login.status()}`);

    await page.waitForURL(
      (url) => url.origin === appOrigin && url.pathname === "/nav",
    );
    await page
      .getByTestId("nav-dashboard-scroll-root")
      .getByRole("main")
      .waitFor({ state: "visible" });
    const nav = page.locator("[data-lumoralingo-app-top-nav]");
    const name = /^(Podcasts?|播客)$/i;
    const podcasts = nav
      .getByRole("link", { name })
      .or(nav.getByRole("button", { name }))
      .filter({ visible: true })
      .first();
    await podcasts.waitFor({ state: "visible" });
    await checkVisibleText();
    check("home-visible", { route: "/nav" });
    await delay(2050);

    await podcasts.click();
    await page.waitForURL(
      (url) => url.origin === appOrigin && url.pathname === "/podcast",
    );
    const library = page.getByTestId("podcast-layout-main");
    await library
      .locator(".navigation-content-entrance")
      .first()
      .waitFor({ state: "visible" });
    assert.equal(
      await library.getByRole("alert").filter({ visible: true }).count(),
      0,
      "Podcasts opened with a visible library error",
    );
    await checkVisibleText();
    check("podcasts-visible", { route: "/podcast" });
    await delay(2500);
  } finally {
    await page.screencast.stop();
  }
}

async function run(outputRoot) {
  const backendOrigin = readBackendOrigin();
  const email = requiredEnvironment("LL_DESKTOP_RECORDING_EMAIL").trim();
  const password = requiredEnvironment("LL_DESKTOP_RECORDING_PASSWORD");
  delete process.env.LL_DESKTOP_RECORDING_EMAIL;
  delete process.env.LL_DESKTOP_RECORDING_PASSWORD;

  // Playwright debug logs can contain the submitted form values.
  delete process.env.DEBUG;
  delete process.env.PWDEBUG;
  const { createSafeElectronEnvironment, redactActivityArtifact } =
    await import("./activity-journey-runner-lib.mjs");
  const safeEnvironment = createSafeElectronEnvironment({}, [email, password]);
  for (const name of Object.keys(process.env)) {
    if (!Object.hasOwn(safeEnvironment, name)) delete process.env[name];
  }
  const { _electron: electron } = await import("playwright");
  const runtime = inspectElectronRuntime();
  assert(
    runtime.ready,
    `Run desktop:runtime:ensure first. ${runtime.reasons.join(", ")}`,
  );
  assert(
    existsSync(desktopMain),
    "Build @lumoralingo/desktop before recording",
  );
  for (const command of ["ffmpeg", "ffprobe"])
    execFileSync(command, ["-version"], mediaOptions);

  mkdirSync(outputRoot, { recursive: true });
  const output = mkdtempSync(join(outputRoot, "login-to-podcasts-"));
  const scratch = mkdtempSync(
    join(tmpdir(), "lumoralingo-desktop-recording-state-"),
  );
  const userData = join(scratch, "user-data");
  const appData = join(scratch, "app-data");
  const rawVideo = join(scratch, "capture.webm");
  const started = performance.now();
  const receipt = {
    backendOrigin,
    viewport,
    startedAt: new Date().toISOString(),
    checkpoints: [],
  };
  const check = (name, details = {}) => {
    receipt.checkpoints.push({
      name,
      elapsedMs: Math.round(performance.now() - started),
      ...details,
    });
    console.log(name);
  };
  console.log(`Desktop recording output ${output}`);
  let server;
  let app;
  try {
    const requireFromWeb = createRequire(join(webRoot, "package.json"));
    process.chdir(webRoot);
    process.env.VITE_API_TARGET = backendOrigin;
    process.env.VITE_LUMORALINGO_CLOUD_API_ORIGIN = backendOrigin;
    const { createServer } = await import(
      pathToFileURL(requireFromWeb.resolve("vite")).href
    );
    server = await createServer({
      root: webRoot,
      configFile: join(webRoot, "vite.config.js"),
      envDir: scratch,
      cacheDir: join(scratch, "vite-cache"),
      logLevel: "error",
      server: { host: "127.0.0.1", port: 0 },
    });
    await server.listen();
    const appOrigin = `http://127.0.0.1:${server.httpServer.address().port}`;
    for (const directory of [userData, appData]) mkdirSync(directory);
    const env = createSafeElectronEnvironment(
      {
        LUMORALINGO_DESKTOP_WEB_URL: appOrigin,
        LUMORALINGO_DESKTOP_BACKEND_MODE: "off",
        LUMORALINGO_DESKTOP_DICTIONARY_MODE: "off",
        LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
        LUMORALINGO_DESKTOP_AUTO_UPDATE: "false",
        LUMORALINGO_DESKTOP_TRAY: "false",
        LUMORALINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
        LUMORALINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
        LUMORALINGO_DESKTOP_APP_DATA_DIR: appData,
        LUMORALINGO_DESKTOP_USER_DATA_DIR: userData,
      },
      [email, password],
    );
    delete env.LUMORALINGO_DESKTOP_AUTO_LAUNCH;
    app = await electron.launch({
      executablePath: runtime.executablePath,
      args: [
        ...getElectronTestSandboxArgs(),
        `--user-data-dir=${userData}`,
        desktopMain,
      ],
      chromiumSandbox: true,
      env,
    });
    receipt.electronVersion = await app.evaluate(
      () => process.versions.electron,
    );
    const page = await app.firstWindow();
    page.setDefaultTimeout(30_000);
    await initializeCloudProfile(page, appOrigin);
    check("electron-ready", { rendererOrigin: appOrigin });
    await recordLoginJourney({
      page,
      appOrigin,
      backendOrigin,
      email,
      password,
      rawVideo,
      check,
    });
    receipt.video = exportVideo(
      rawVideo,
      join(output, "login-to-podcasts.mp4"),
    );
    receipt.result = "passed";
    check("video-verified");
    console.log(receipt.video.path);
  } catch (error) {
    receipt.result = "failed";
    receipt.error = redactActivityArtifact(String(error.message), {
      secrets: [email, password],
    });
    throw new Error(receipt.error);
  } finally {
    try {
      await app?.close();
    } finally {
      try {
        await server?.close();
      } finally {
        try {
          rmSync(scratch, {
            recursive: true,
            force: true,
            maxRetries: 4,
            retryDelay: 250,
          });
        } finally {
          receipt.temporaryProfileRemoved = !existsSync(scratch);
          writeFileSync(
            join(output, "receipt.json"),
            JSON.stringify(receipt, null, 2) + "\n",
          );
        }
      }
    }
  }
}

try {
  const { values } = parseArgs({
    options: { "output-dir": { type: "string" }, help: { type: "boolean" } },
  });
  if (values.help) {
    console.log(`Usage: pnpm --filter @lumoralingo/desktop record:login-podcasts [--output-dir PATH]
Set LL_DESKTOP_RECORDING_BACKEND_URL, LL_DESKTOP_RECORDING_EMAIL, and LL_DESKTOP_RECORDING_PASSWORD.
The default output base is ${join(tmpdir(), "lumoralingo-desktop-recordings")}.`);
  } else {
    const outputRoot = values["output-dir"]
      ? resolve(process.env.INIT_CWD || process.cwd(), values["output-dir"])
      : join(tmpdir(), "lumoralingo-desktop-recordings");
    await run(outputRoot);
  }
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
