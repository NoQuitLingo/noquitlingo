import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { fileURLToPath } from "node:url";
import { chromium, _electron } from "playwright";
import { createServer } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const electron = process.argv.includes("--electron");
const kind = `${process.platform}-${electron ? "electron" : "chromium"}`;
const output = path.resolve(
  process.env.FINALE_EVIDENCE_DIR || path.join(os.tmpdir(), "book-finale-lab"),
  kind,
);
await mkdir(output, { recursive: true });
const profile = await mkdtemp(path.join(os.tmpdir(), "book-finale-profile-"));
const server = await createServer({
  root,
  server: { host: "127.0.0.1", port: 0 },
});
await server.listen();
const url = server.resolvedUrls.local[0];
let app, browser, context;
const errors = [];
const checks = [];
try {
  let page;
  if (electron) {
    app = await _electron.launch({
      executablePath: process.env.FINALE_ELECTRON_EXECUTABLE,
      args: [path.join(root, "desktop/main.cjs")],
      env: {
        ...process.env,
        FINALE_DEMO_URL: url,
        FINALE_DEMO_PROFILE: profile,
      },
    });
    page = await app.firstWindow();
  } else {
    browser = await chromium.launch({ headless: false });
    context = await browser.newContext({
      viewport: { width: 1000, height: 820 },
      recordVideo: { dir: output, size: { width: 1000, height: 820 } },
    });
    page = await context.newPage();
    await page.goto(url);
  }
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (event) => {
    if (event.type() === "error") errors.push(event.text());
  });
  const stage = page.getByTestId("finale-stage");
  const phase = async (expected) =>
    page.waitForFunction(
      (value) =>
        document.querySelector('[data-testid="finale-stage"]')?.dataset
          .phase === value,
      expected,
    );
  const frames = async (count) =>
    page.evaluate(
      (amount) =>
        new Promise((resolve) => {
          let remaining = amount;
          const tick = () =>
            --remaining <= 0 ? resolve() : requestAnimationFrame(tick);
          requestAnimationFrame(tick);
        }),
      count,
    );
  const snap = async (name) => {
    await page.screenshot({ path: path.join(output, name + ".png") });
  };
  await stage.waitFor();
  await phase("reading");
  await snap("01-reading");
  const box = await stage.boundingBox();
  assert.ok(box && box.height > 400);
  const x = box.x + box.width * 0.67;
  const y = box.y + box.height * 0.79;
  const pull = async (distance, steps = 12) =>
    page.mouse.move(x, y - distance, { steps });

  await page.mouse.move(x, y);
  await page.mouse.down();
  await pull(45);
  await page.mouse.up();
  await page.waitForFunction(
    () =>
      Number(
        document.querySelector('[data-testid="finale-stage"]').dataset.fold,
      ) === 0,
  );
  await phase("reading");
  checks.push("short pull cancels");

  await page.mouse.move(x, y);
  await page.mouse.down();
  await pull(120);
  const first = Number(await stage.getAttribute("data-fold"));
  await snap("02-held-past-threshold");
  await pull(250, 18);
  const second = Number(await stage.getAttribute("data-fold"));
  assert.ok(
    first > 0.5 && second > first + 0.1,
    `Pull must keep moving: ${first} -> ${second}`,
  );
  await snap("03-held-further");
  await page.mouse.up();
  await phase("celebrating");
  await frames(10);
  await snap("04-confetti");
  await frames(35);
  await snap("05-confetti-falling");
  checks.push(
    "pull remains continuous beyond readiness",
    "release closes and celebrates",
  );

  await page.getByRole("button", { name: "Open book again" }).click();
  await phase("reading");
  await page.getByRole("button", { name: "Play without pulling" }).click();
  await phase("celebrating");
  await frames(10);
  await snap("06-replay");
  checks.push("replay works");
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await phase("reading");
  await page.getByLabel("Reduced motion", { exact: true }).check();
  await phase("reading");
  await page.getByRole("button", { name: "Play without pulling" }).click();
  await phase("celebrating");
  await frames(10);
  await snap("07-reduced-motion");
  checks.push("reduced motion still completes without particle launch");
  await page.getByLabel("Reduced motion", { exact: true }).uncheck();
  await phase("reading");
  await page.getByRole("button", { name: "Play without pulling" }).click();
  await page.getByRole("button", { name: "Reset", exact: true }).click();
  await phase("reading");
  await frames(40);
  await phase("reading");
  checks.push("reset cancels in-flight completion");
  if (!electron) {
    await page.setViewportSize({ width: 390, height: 844 });
    await snap("08-phone-width");
    await page.getByRole("button", { name: "Play without pulling" }).click();
    await phase("celebrating");
    await frames(10);
    await snap("09-phone-width-confetti");
    checks.push("phone-width layout completes");
  }
  assert.deepEqual(errors, []);
  await writeFile(
    path.join(output, "report.json"),
    JSON.stringify(
      {
        kind,
        url,
        checks,
        errors,
        foldAtThreshold: first,
        foldAfterFurtherPull: second,
        status: "passed",
      },
      null,
      2,
    ),
  );
  console.log(
    JSON.stringify({ kind, checks, output, status: "passed" }, null, 2),
  );
} catch (error) {
  await writeFile(
    path.join(output, "report.json"),
    JSON.stringify(
      { kind, checks, errors, status: "failed", failure: String(error) },
      null,
      2,
    ),
  );
  throw error;
} finally {
  await context?.close();
  await browser?.close();
  await app?.close();
  await server.close();
  await rm(profile, { recursive: true, force: true });
}
