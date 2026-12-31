// Opt-in real model run. Start with scripts/comic_ocr_desktop_e2e.py.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { _electron as electron } from "playwright";
import {
  getElectronTestSandboxArgs,
  inspectElectronRuntime,
} from "./electron-runtime-lib.mjs";

const {
  OCR_BASE_URL: renderer,
  OCR_COMIC_ID: id,
  OCR_EXPECT: word,
  OCR_ROOT: root,
  OCR_EMAIL: email,
  OCR_PASSWORD: password,
} = process.env;
assert(
  root &&
    word &&
    id &&
    email &&
    password &&
    /^http:\/\/127\.0\.0\.1:\d+$/.test(renderer),
);
const profile = join(root, "profile");
const appData = join(profile, "data");
mkdirSync(appData, { recursive: true });
const mainEntry = resolve(import.meta.dirname, "../out/main/index.js");
const executablePath = inspectElectronRuntime().executablePath;
const unexpected = [];
let app;
async function launch() {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(([key]) =>
      /^(PATH|PATHEXT|COMSPEC|SYSTEMROOT|WINDIR|SYSTEMDRIVE|PROGRAMFILES|PROGRAMDATA|PROCESSOR_ARCHITECTURE|NUMBER_OF_PROCESSORS|LANG|LC_ALL|DISPLAY|WAYLAND_DISPLAY|XAUTHORITY|XDG_RUNTIME_DIR|DBUS_SESSION_BUS_ADDRESS)$/i.test(
        key,
      ),
    ),
  );
  app = await electron.launch({
    executablePath,
    cwd: profile,
    chromiumSandbox: true,
    args: [
      ...getElectronTestSandboxArgs(),
      `--user-data-dir=${profile}`,
      "--disable-background-networking",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      "--use-mock-keychain",
      "--password-store=basic",
      mainEntry,
    ],
    env: {
      ...(process.env.HF_HUB_CACHE && {
        HF_HUB_CACHE: process.env.HF_HUB_CACHE,
      }),
      ...(process.env.HF_HOME && { HF_HOME: process.env.HF_HOME }),
      ...env,
      HOME: profile,
      TEMP: profile,
      TMP: profile,
      USERPROFILE: profile,
      APPDATA: profile,
      LOCALAPPDATA: profile,
      NOQUITLINGO_DESKTOP_WEB_URL: renderer,
      NOQUITLINGO_DESKTOP_BACKEND_MODE: "off",
      NOQUITLINGO_DESKTOP_DICTIONARY_MODE: "off",
      NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
      NOQUITLINGO_DESKTOP_AUTO_UPDATE: "false",
      NOQUITLINGO_DESKTOP_TRAY: "false",
      NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
      NOQUITLINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
      NOQUITLINGO_DESKTOP_USER_DATA_DIR: profile,
      NOQUITLINGO_DESKTOP_APP_DATA_DIR: appData,
    },
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(25000);
  await page.waitForURL(renderer + "/**");
  return page;
}
const button = (name) => page.getByRole("button", { name, exact: true }).last();
const click = (label) => page.getByText(label, { exact: true }).first().click();
const go = (path) =>
  page.goto(renderer + path, { waitUntil: "domcontentloaded" });
const reader = () => go("/comic/" + id);
const model = () => page.getByRole("group", { name: "PaddleOCR-VL 1.8" });
const regions = () => page.locator('button[aria-label^="OCR region "]');
const speech = () =>
  regions().evaluateAll((bs) => bs.map((b) => b.getAttribute("aria-label")));
const localStatus = () =>
  page.evaluate(() => window.noQuitLingoDesktop.comicOcr.status());
const recordRequests = () =>
  page.on("request", (request) => {
    const { pathname } = new URL(request.url());
    if (pathname.startsWith("/api/content/ocr") && request.method() !== "GET")
      unexpected.push(pathname);
  });
let page;
try {
  page = await launch();
  await page.locator("input").first().fill(renderer);
  await button("Connect to my server").click();
  await click("Sign in with email");
  await page
    .locator("input[type=email],input[autocomplete=username]")
    .first()
    .fill(email);
  const pwd = page.locator("input[type=password]").first();
  await pwd.fill(password);
  await pwd.press("Enter");
  // The isolated account uses the real English onboarding screens.
  for (let i = 0; i < 5; i++) {
    await button("Continue").click();
    await page.waitForTimeout(450);
  }
  await click("Skip to podcasts");
  await click("Not now");
  await click("Finish");
  await button("Settings").waitFor();
  await go("/settings");
  await click("Beta features");
  const comics = button("Comics");
  if ((await comics.getAttribute("aria-pressed")) === "false")
    await comics.click();
  await click("Content & Playback");
  await button("On this device").click();
  await model()
    .getByRole("button", { name: /Download/ })
    .click();
  await model()
    .getByRole("button", { name: /Remove/ })
    .waitFor({ timeout: 1800000 });
  assert((await localStatus()).installed);
  console.log("PaddleOCR-VL and DocLayout installed");
  recordRequests();
  await reader();
  await button("Reader tools").click();
  await button("Scan page on this device").waitFor();
  await page.waitForFunction(() =>
    Array.from(document.images).some(
      (i) => i.offsetWidth > 100 && i.complete && i.naturalWidth > 0,
    ),
  );
  await app.context().setOffline(true);
  await button("Scan page on this device").click();
  await regions().first().waitFor({ timeout: 610000 });
  const labels = await speech();
  const index = labels.findIndex((label) => label.includes(word));
  assert(index >= 0, "First page lacks the expected text");
  await regions().nth(index).click();
  await button(word).click();
  await page.getByText("Open Settings", { exact: true }).waitFor();
  assert((await localStatus()).hasResults);
  console.log(
    "Offline page scan and word selection passed",
    labels.length,
    "regions",
  );
  await app.context().setOffline(false);
  await app.close();
  app = undefined;
  page = await launch();
  recordRequests();
  await button("Settings").waitFor();
  await reader();
  await regions().first().waitFor();
  assert.deepEqual(await speech(), labels);
  console.log("Saved regions and order restored after Electron restart");
  if (process.env.OCR_BATCH === "1") {
    await go("/comic");
    await page.getByRole("button", { name: /More options for Comic/ }).click();
    await button("Scan whole comic on this device").click();
    await button("OCR Scan").click();
    await page.getByText(/1 ready .*0 failed/).waitFor();
    await button("Cancel").click();
    await page.getByText("OCR cancelled", { exact: true }).waitFor();
    await button("Try again").click();
    await button("Cancel").waitFor();
    await page
      .getByText(/OCR (ready|complete|failed)/i)
      .first()
      .or(button("Scan again"))
      .first()
      .waitFor({ timeout: 1800000 });
    await button("Scan again").waitFor();
    assert.match(await page.locator("body").innerText(), /0 failed/);
    console.log("Whole comic cancellation and resume passed");
    if (process.env.OCR_SCREENSHOT_DIR)
      await page.screenshot({
        path: join(process.env.OCR_SCREENSHOT_DIR, "completed.png"),
      });
  }
  assert.deepEqual(unexpected, []);
  await go("/settings");
  await click("Content & Playback");
  await button("Clear saved scans").click();
  await button("Clear").click();
  await button("Clear saved scans").waitFor({ state: "hidden" });
  assert(!(await localStatus()).hasResults);
  await model()
    .getByRole("button", { name: /Remove/ })
    .click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: /Remove/ })
    .click();
  await model()
    .getByRole("button", { name: /Download/ })
    .waitFor();
  assert(!(await localStatus()).installed);
  console.log("Clear scans and remove model passed");
} finally {
  await app?.close();
}
