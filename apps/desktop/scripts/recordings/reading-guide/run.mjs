import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "playwright";
import {
  createSafeElectronEnvironment,
  redactActivityArtifact,
} from "../../activity-journey-runner-lib.mjs";
import { recordingReadyPath, withDesktopSession } from "../desktop-session.mjs";
import {
  checkRecordingTools,
  recordPage,
  recordingViewport,
} from "../recording.mjs";
import { preparePage } from "./fixture.mjs";
import { readerUI, scenarios } from "./scenarios.mjs";

const repo = fileURLToPath(new URL("../../../../../", import.meta.url));
const backendOrigin = "http://127.0.0.1:1"; // No backend: the renderer API is fixture-only.
const replay = "pnpm --filter @noquitlingo/desktop record:reading-guide";
const errorText = (error) =>
  redactActivityArtifact(
    String(error.message ?? error).replace(/\x1b\[[0-9;]*m/g, ""),
  );
const mediaLink = (label, file) => ({ label, file });

function trackPage(page, surface, pass) {
  page.on("pageerror", (error) =>
    pass.rendererErrors.push({ surface, error: errorText(error) }),
  );
  page.on("console", (msg) => {
    if (msg.type() === "error")
      pass.consoleErrors.push({ surface, message: errorText(msg.text()) });
  });
}

async function screenshot(page, output, row, passIndex) {
  const file = `evidence/pass-${passIndex}/${row.id}.png`;
  const path = join(output, file);
  await page.screenshot({ path, timeout: 6000 });
  const bytes = readFileSync(path);
  assert.equal(
    bytes.subarray(0, 8).toString("hex"),
    "89504e470d0a1a0a",
    "Invalid screenshot PNG",
  );
  assert(
    bytes.readUInt32BE(16) > 0 && bytes.readUInt32BE(20) > 0,
    "Screenshot has no pixels",
  );
  row.evidence.push(mediaLink("Checkpoint", file));
}

async function recordScenario(scenario, ctx, pass, output) {
  const { page, controls } = ctx;
  const rows = pass.cases.filter((row) => row.scenario === scenario.id);
  const clip = {
    id: scenario.id,
    title: scenario.title,
    surface: scenario.browser ? "Chromium Web" : "Electron",
  };
  pass.scenarios.push(clip);
  console.log(`  ${scenario.id}`);
  try {
    if (!scenario.browser) {
      const win = await ctx.app.browserWindow(page);
      await win.evaluate((window, dark) => {
        if (window.isMaximized()) window.unmaximize();
        const [minimumWidth, minimumHeight] = window.getMinimumSize();
        window.setSize(dark ? minimumWidth : 1280, dark ? minimumHeight : 820);
      }, Boolean(scenario.dark));
      await page.emulateMedia({
        colorScheme: scenario.dark ? "dark" : "light",
      });
    }
    await scenario.prepare?.(ctx);
    clip.viewport = await page.evaluate(() => ({
      width: innerWidth,
      height: innerHeight,
      devicePixelRatio,
    }));
    const file = `clips/pass-${pass.index}/${scenario.id}.mp4`;
    const video = await recordPage(page, join(output, file), async () => {
      const start = performance.now();
      await delay(800);
      for (const [index, check] of scenario.steps.entries()) {
        const row = rows[index];
        row.seconds = Math.round((performance.now() - start) / 1000);
        try {
          row.details = await check.run(ctx);
          await screenshot(page, output, row, pass.index);
          row.status = "No issue";
          row.result = check.result;
          console.log(`    PASS ${check.id}`);
          await delay(900);
        } catch (error) {
          row.status = "Issue";
          row.result = errorText(error);
          console.error(`    ISSUE ${check.id}: ${row.result.split("\n")[0]}`);
          await screenshot(page, output, row, pass.index).catch(() => {});
          for (const remaining of rows.slice(index + 1))
            remaining.result = `Not reached because ${row.id} did not pass.`;
          await delay(1100);
          break;
        }
      }
    });
    const { path: _path, ...metadata } = video;
    clip.video = { file, ...metadata };
    for (const row of rows) {
      if (row.seconds === undefined) continue;
      const time = `${Math.floor(row.seconds / 60)}:${String(row.seconds % 60).padStart(2, "0")}`;
      row.clips.push(mediaLink(`Play clip · ≈ ${time}`, file));
    }
  } catch (error) {
    clip.error = errorText(error);
    console.error(`    BLOCKED: ${clip.error.split("\n")[0]}`);
    for (const row of rows.filter((row) => row.status === "Pending"))
      row.result = clip.error;
    await screenshot(
      page,
      output,
      rows.find((row) => row.status === "Pending") ?? rows[0],
      pass.index,
    ).catch(() => {});
  } finally {
    controls.readGate?.resolve();
    controls.readGate = null;
    controls.failLoad = false;
    controls.failDictionary = false;
  }
}

async function withBrowser(appOrigin, usePage) {
  const hasBundledChromium = existsSync(chromium.executablePath());
  const browser = await chromium.launch(
    hasBundledChromium ? {} : { channel: "chrome" },
  );
  try {
    const page = await browser.newPage({
      viewport: recordingViewport,
      colorScheme: "light",
      serviceWorkers: "block",
    });
    page.setDefaultTimeout(12_000);
    await page.goto(new URL(recordingReadyPath, appOrigin).href, {
      waitUntil: "domcontentloaded",
    });
    return await usePage(page);
  } finally {
    await browser.close();
  }
}

async function runPass(index, chosen, output) {
  const scratch = mkdtempSync(join(tmpdir(), "noquitlingo-reading-guide-"));
  mkdirSync(join(output, "clips", `pass-${index}`), { recursive: true });
  mkdirSync(join(output, "evidence", `pass-${index}`), { recursive: true });
  const pass = {
    index,
    scenarios: [],
    rendererErrors: [],
    consoleErrors: [],
    unhandledApi: [],
    cases: chosen.flatMap((scenario) =>
      scenario.steps.map((check) => ({
        id: `${scenario.id}.${check.id}`,
        scenario: scenario.id,
        title: check.title,
        status: "Pending",
        result: "The check was not reached.",
        clips: [],
        evidence: [],
      })),
    ),
  };
  console.log(`Pass ${index} (new isolated Electron profile)`);
  try {
    await withDesktopSession(
      {
        backendOrigin,
        scratch,
        environment: createSafeElectronEnvironment(),
        startBlank: true,
      },
      async ({ page, app, appOrigin, electronVersion }) => {
        pass.electronVersion = electronVersion;
        page.setDefaultTimeout(12_000);
        trackPage(page, "Electron", pass);
        const desktop = await preparePage(page, appOrigin);
        const ctx = { page, app, ui: readerUI(page, appOrigin), ...desktop };
        for (const scenario of chosen.filter((scenario) => !scenario.browser))
          await recordScenario(scenario, ctx, pass, output);
        pass.unhandledApi.push(
          ...desktop.api.unhandled.map((entry) => ({
            surface: "Electron",
            ...entry,
          })),
        );
        for (const scenario of chosen.filter((scenario) => scenario.browser)) {
          try {
            await withBrowser(appOrigin, async (webPage) => {
              trackPage(webPage, "Chromium Web", pass);
              const web = await preparePage(webPage, appOrigin);
              await recordScenario(
                scenario,
                { page: webPage, ui: readerUI(webPage, appOrigin), ...web },
                pass,
                output,
              );
              pass.unhandledApi.push(
                ...web.api.unhandled.map((entry) => ({
                  surface: "Chromium Web",
                  ...entry,
                })),
              );
            });
          } catch (error) {
            const message = errorText(error);
            pass.scenarios.push({
              id: scenario.id,
              title: scenario.title,
              surface: "Chromium Web",
              error: message,
            });
            for (const row of pass.cases.filter(
              (row) => row.scenario === scenario.id,
            ))
              row.result = message;
          }
        }
      },
    );
  } catch (error) {
    pass.error = errorText(error);
    console.error(pass.error);
  } finally {
    try {
      rmSync(scratch, {
        force: true,
        recursive: true,
        maxRetries: 4,
        retryDelay: 250,
      });
    } catch (error) {
      pass.cleanupError = errorText(error);
    }
    pass.profileRemoved = !existsSync(scratch);
    writeFileSync(
      join(output, "evidence", `pass-${index}.json`),
      JSON.stringify(pass, null, 2) + "\n",
    );
  }
  return pass;
}

function summarize(pass, chosen) {
  const ok = pass.cases.filter((row) => row.status === "No issue").length;
  const issues = pass.cases.filter((row) => row.status === "Issue").length;
  const videos = pass.scenarios.filter((scenario) => scenario.video).length;
  return {
    ok,
    issues,
    pending: pass.cases.length - ok - issues,
    videos,
    success:
      ok === pass.cases.length &&
      videos === chosen.length &&
      !pass.error &&
      pass.profileRemoved &&
      !pass.rendererErrors.length &&
      !pass.unhandledApi.length,
  };
}

function writeReport({ output, meta, chosen, passes, viewer }) {
  const last = passes.at(-1);
  const escape = (text) =>
    String(text).trim().split(/\r?\n/)[0].replaceAll("|", "\\|");
  const links = (items) =>
    items.map(({ label, file }) => `[${label}](${file})`).join(" · ") || "—";
  const tally = summarize(last, chosen);
  const summaries = passes.map((pass) => {
    const counts = summarize(pass, chosen);
    return `| [${pass.index}](evidence/pass-${pass.index}.json) | ${counts.success ? "PASS" : "REVIEW"} | ${counts.ok} | ${counts.issues} | ${counts.pending} | ${counts.videos}/${chosen.length} | ${pass.rendererErrors.length} | ${pass.unhandledApi.length} | ${pass.profileRemoved ? "Yes" : "No"} |`;
  });
  const videos = last.scenarios.map((scenario) => {
    const { viewport, video } = scenario;
    return `| ${scenario.title} | ${scenario.surface} | ${viewport ? `${viewport.width}×${viewport.height} @ ${viewport.devicePixelRatio}` : "—"} | ${video ? `[Play MP4](${video.file}) (${video.durationSeconds.toFixed(1)} s)` : escape(scenario.error ?? "Not recorded")} |`;
  });
  const rows = last.cases.map(
    (row) =>
      `| \`${row.id}\` | ${row.title} | ${row.status} | ${escape(row.result)} | ${links([...row.clips, ...row.evidence])} |`,
  );
  const notices = last.consoleErrors.length
    ? `\n- The renderer emitted ${last.consoleErrors.length} console error entries; review the raw receipt. The dictionary and chapter retry checks deliberately return HTTP 503.`
    : "";
  const fullMatrix = chosen.length === scenarios.length;
  const scope = fullMatrix
    ? "Full Reading Guide matrix"
    : "Selected Reading Guide scenarios";
  const coverage = fullMatrix
    ? "First presentation, guide controls and first-use choices, dismissal and re-entry, live lookup/retry, image-only EPUB and PDF boundaries, limited EPUB, chapter retry, and direct Study on Web."
    : `Only the ${chosen.length} scenarios listed under Recordings.`;
  const replayCommand = [
    replay,
    ...(passes.length === 1 ? ["--passes 1"] : []),
    ...(fullMatrix ? [] : chosen.map(({ id }) => `--only ${id}`)),
  ].join(" ");
  const report = `# Desktop Reading Guide — QA review\n\n**${scope}. ${tally.ok}/${last.cases.length} verified; ${tally.issues} issues; ${tally.pending} pending.**\n\n- Commit: \`${meta.commit}\` (working development checkout).\n- Platform: \`${meta.platform}\`, Electron \`${last.electronVersion ?? "not launched"}\`; one fresh isolated profile per pass.\n- Capture: ${meta.startedAt}; actual viewport sizes are below. H.264 clips were fully decoded before publication. Checkpoint times are approximate offsets within their clip.\n- Environment: real Desktop shell and Vite renderer with deterministic EPUB, book, dictionary, and account fixtures. No credentials, production API, or existing user profile used.${chosen.some(({ browser }) => browser) ? " The Chromium case is the ordinary-Web comparison, not Electron." : ""}\n- Scope: ${coverage} This is not app-wide QA and does not cover Mobile, other locales, all OSes, or live services.${notices}\n\n## Review\n\n${viewer ? "Open [Open-Electron-QA.exe](Open-Electron-QA.exe) on Windows. Filter by status or search by case. Click a clip to play it in your default player. Keep the executable beside \\`clips\\` and \\`evidence\\` when moving it.".replaceAll("\\`", "`") : "Use the video and checkpoint links below. The Windows review executable was not built; see `run.json` for details."}\n\n## Fresh-pass results\n\n| Pass receipt | Result | Verified | Issues | Pending | Verified clips | Runtime errors | Unhandled fixture API | Profile removed |\n| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | --- |\n${summaries.join("\n")}\n\n## Recordings\n\n| Scenario | Surface | CSS viewport | Recording |\n| --- | --- | --- | --- |\n${videos.join("\n")}\n\n## Case-by-case results (latest pass)\n\n| ID | Check | Status | Observed | Evidence |\n| --- | --- | --- | --- | --- | --- |\n${rows.join("\n")}\n\n## Replay\n\nFrom the repository root on a development machine with the pinned Electron runtime, \`ffmpeg\`, and \`ffprobe\`. The optional Web comparison uses installed Playwright Chromium or Chrome. The Windows review table requires .NET Framework 4.x / WPF.\n\n\`\`\`powershell\npnpm --filter @noquitlingo/desktop desktop:runtime:ensure\npnpm --filter @noquitlingo/desktop build\n${replayCommand}\n\`\`\`\n\n[Case input for the existing review table](review-cases.json) · [Run metadata](run.json)\n`;
  writeFileSync(join(output, "REVIEW.md"), report);
}

async function main() {
  const { values } = parseArgs({
    options: {
      list: { type: "boolean" },
      only: { type: "string", multiple: true },
      passes: { type: "string", default: "2" },
      "output-dir": { type: "string" },
    },
  });
  if (values.list) {
    for (const scenario of scenarios)
      console.log(`${scenario.id}\t${scenario.title}`);
    return;
  }
  const chosen = values.only
    ? scenarios.filter((scenario) => values.only.includes(scenario.id))
    : scenarios;
  assert(
    chosen.length &&
      (!values.only || chosen.length === new Set(values.only).size),
    "Unknown --only scenario. Use --list.",
  );
  const passCount = Number(values.passes);
  assert(passCount === 1 || passCount === 2, "--passes must be 1 or 2");
  await checkRecordingTools();
  const outputRoot = values["output-dir"]
    ? resolve(process.env.INIT_CWD ?? process.cwd(), values["output-dir"])
    : join(repo, ".tmp", "desktop-reading-guide");
  mkdirSync(outputRoot, { recursive: true });
  const output = mkdtempSync(join(outputRoot, "run-"));
  const meta = {
    commit: execFileSync("git", ["rev-parse", "--short", "HEAD"], {
      cwd: repo,
      encoding: "utf8",
    }).trim(),
    startedAt: new Date().toISOString(),
    platform: `${process.platform}-${process.arch}`,
  };
  console.log(`Review output: ${output}`);
  const passes = [];
  for (let index = 1; index <= passCount; index++)
    passes.push(await runPass(index, chosen, output));
  const rows = passes.at(-1).cases;
  writeFileSync(
    join(output, "review-cases.json"),
    JSON.stringify({ locale: "en-US", cases: rows }, null, 2) + "\n",
  );
  const build =
    process.platform === "win32"
      ? spawnSync(
          process.execPath,
          [
            fileURLToPath(
              new URL("../review-table/build.mjs", import.meta.url),
            ),
            output,
          ],
          { encoding: "utf8", windowsHide: true },
        )
      : null;
  const viewer =
    build?.status === 0 && existsSync(join(output, "Open-Electron-QA.exe"));
  if (build?.stdout) process.stdout.write(build.stdout);
  if (build?.stderr) process.stderr.write(build.stderr);
  writeFileSync(
    join(output, "run.json"),
    JSON.stringify(
      {
        ...meta,
        reviewProgramBuilt: viewer,
        reviewProgramError: build?.status
          ? build.stderr.trim()
          : build?.error?.message,
        passes: passes.map((pass) => summarize(pass, chosen)),
      },
      null,
      2,
    ) + "\n",
  );
  writeReport({ output, meta, chosen, passes, viewer });
  console.log(join(output, "REVIEW.md"));
  if (
    !passes.every((pass) => summarize(pass, chosen).success) ||
    (process.platform === "win32" && !viewer)
  )
    process.exitCode = 1;
}

main().catch((error) => {
  console.error(errorText(error));
  process.exitCode = 1;
});
