import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import {
  filterStoryEntries,
  formatStoryEntries,
  formatStoryGroups,
  listStoryGroups,
  sanitizeStoryId,
} from "../../../scripts/storybook-groups.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const webRoot = path.resolve(scriptDir, "..");
const staticRoot = path.join(webRoot, "storybook-static");

const VIEWPORT_PRESETS = {
  desktop: { width: 1440, height: 1024 },
  mobile: { width: 390, height: 844 },
};

const DEFAULT_OPTIONS = {
  baseUrl: null,
  output: null,
  viewport: "desktop",
  fullPage: true,
  includeDocs: false,
  storyPrefix: null,
  storyIds: [],
  groups: [],
  listGroups: false,
  listStories: false,
  jsonOutput: false,
  limit: null,
  waitMs: 300,
  timeoutMs: 15000,
};

function readOption(argv, index, name) {
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} requires a value`);
  }
  return value;
}

function readNumberOption(argv, index, name, { positive = false } = {}) {
  const raw = readOption(argv, index, name);
  const value = Number(raw);
  const invalid =
    !Number.isFinite(value) || (positive ? value <= 0 : value < 0);
  if (invalid) {
    throw new Error(
      `${name} must be a ${positive ? "positive" : "non-negative"} number`,
    );
  }
  return value;
}

export function parseArgs(argv) {
  const options = { ...DEFAULT_OPTIONS };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--":
        break;
      case "--base-url":
        options.baseUrl = readOption(argv, index, arg);
        index += 1;
        break;
      case "--output":
      case "--out":
        options.output = readOption(argv, index, arg);
        index += 1;
        break;
      case "--viewport":
        options.viewport = readOption(argv, index, arg);
        index += 1;
        break;
      case "--full-page":
        options.fullPage = true;
        break;
      case "--viewport-only":
        options.fullPage = false;
        break;
      case "--include-docs":
        options.includeDocs = true;
        break;
      case "--story-prefix":
        options.storyPrefix = readOption(argv, index, arg);
        index += 1;
        break;
      case "--story-id":
        options.storyIds = [...options.storyIds, readOption(argv, index, arg)];
        index += 1;
        break;
      case "--group":
        options.groups = [...options.groups, readOption(argv, index, arg)];
        index += 1;
        break;
      case "--list-groups":
        options.listGroups = true;
        break;
      case "--list-stories":
        options.listStories = true;
        break;
      case "--json":
        options.jsonOutput = true;
        break;
      case "--limit":
        options.limit = readNumberOption(argv, index, arg, { positive: true });
        index += 1;
        break;
      case "--wait-ms":
        options.waitMs = readNumberOption(argv, index, arg);
        index += 1;
        break;
      case "--timeout-ms":
        options.timeoutMs = readNumberOption(argv, index, arg, {
          positive: true,
        });
        index += 1;
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  return options;
}

export function parseViewport(value) {
  if (VIEWPORT_PRESETS[value]) {
    return { ...VIEWPORT_PRESETS[value], name: value };
  }

  const match = /^(\d+)x(\d+)$/i.exec(value);
  if (!match) {
    throw new Error(
      `Unknown viewport "${value}". Use desktop, mobile, or WIDTHxHEIGHT.`,
    );
  }

  const width = Number(match[1]);
  const height = Number(match[2]);
  if (width < 200 || height < 200) {
    throw new Error(
      "Custom viewport dimensions must each be at least 200 pixels",
    );
  }
  return { width, height, name: `${width}x${height}` };
}

export function selectStoryEntries(index, options = {}) {
  const entries = filterStoryEntries(Object.values(index?.entries ?? {}), {
    includeDocs: options.includeDocs,
    storyPrefix: options.storyPrefix,
    storyIds: options.storyIds,
    groups: options.groups,
  });

  return options.limit ? entries.slice(0, options.limit) : entries;
}

export function buildStoryUrl(baseUrl, entry) {
  const url = new URL("/iframe.html", baseUrl);
  url.searchParams.set("id", entry.id);
  url.searchParams.set("viewMode", entry.type === "docs" ? "docs" : "story");
  return url.href;
}

export function readPngMetadata(buffer) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (
    !Buffer.isBuffer(buffer) ||
    buffer.length < 24 ||
    !buffer.subarray(0, 8).equals(signature)
  ) {
    throw new Error("Artifact is not a valid PNG file");
  }

  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width <= 0 || height <= 0) {
    throw new Error("PNG dimensions are invalid");
  }

  return { bytes: buffer.length, width, height };
}

function timestampSlug() {
  return new Date().toISOString().replace(/[.:]/g, "-");
}

function defaultOutputPath() {
  return path.join(
    os.tmpdir(),
    "noquitlingo-storybook",
    `web-${timestampSlug()}`,
  );
}

export async function prepareOutputDirectory(outputRoot) {
  try {
    const entries = await fs.readdir(outputRoot);
    if (entries.length > 0) {
      throw new Error(
        `Output directory is not empty: ${outputRoot}. Choose a new directory so stale artifacts cannot be mixed into this run.`,
      );
    }
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    await fs.mkdir(outputRoot, { recursive: true });
  }
}

async function startStaticPreview() {
  process.env.STORYBOOK = "true";
  const { preview } = await import("vite");
  let server;
  try {
    server = await preview({
      configFile: false,
      root: webRoot,
      logLevel: "error",
      build: { outDir: "storybook-static" },
      preview: { host: "127.0.0.1", port: 0, strictPort: false },
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Unable to start the local Storybook preview (${detail}). Start Storybook separately and retry with --base-url http://127.0.0.1:6006.`,
    );
  }
  const address = server.httpServer.address();
  if (!address || typeof address === "string") {
    await new Promise((resolve) => server.httpServer.close(resolve));
    throw new Error("Vite preview did not expose a local TCP address");
  }

  return {
    baseUrl: `http://127.0.0.1:${address.port}`,
    close: () => new Promise((resolve) => server.httpServer.close(resolve)),
  };
}

async function loadStoryIndex(baseUrl, timeoutMs) {
  const indexUrl = new URL("/index.json", baseUrl);
  let response;
  try {
    response = await fetch(indexUrl, {
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(
      `Unable to reach Storybook at ${indexUrl.origin} (${detail}). Start the Web Storybook server or pass a reachable --base-url.`,
    );
  }
  if (!response.ok) {
    throw new Error(
      `Storybook index request failed with HTTP ${response.status} at ${indexUrl}`,
    );
  }
  const index = await response.json();
  if (!index?.entries || typeof index.entries !== "object") {
    throw new Error("Storybook index.json does not contain an entries object");
  }
  return index;
}

export async function discoverStorybookEntries(options) {
  options = { ...DEFAULT_OPTIONS, ...(options ?? {}) };
  let previewServer = null;
  try {
    if (!options.baseUrl) {
      try {
        await fs.access(path.join(staticRoot, "index.json"));
      } catch (error) {
        if (error?.code !== "ENOENT") throw error;
        throw new Error(
          `Web Storybook static output is missing at ${staticRoot}. Run pnpm storybook:web:build first, or pass --base-url to a running Storybook server.`,
        );
      }
      previewServer = await startStaticPreview();
    }
    const baseUrl = options.baseUrl ?? previewServer.baseUrl;
    const storyIndex = await loadStoryIndex(baseUrl, options.timeoutMs);
    const entries = Object.values(storyIndex.entries ?? {});
    return { baseUrl, entries };
  } finally {
    await previewServer?.close().catch(() => {});
  }
}

export async function discoverStorybookGroups(options) {
  options = { ...DEFAULT_OPTIONS, ...(options ?? {}) };
  const listing = await discoverStorybookEntries(options);
  return {
    ...listing,
    groups: listStoryGroups(listing.entries, {
      includeDocs: options.includeDocs,
      storyPrefix: options.storyPrefix,
      storyIds: options.storyIds,
    }),
  };
}

async function waitForStory(page, entry, options) {
  await page.waitForFunction(
    () =>
      document.body.classList.contains("sb-show-main") ||
      document.body.classList.contains("sb-show-errordisplay"),
    null,
    { timeout: options.timeoutMs },
  );

  const state = await page.evaluate(
    (viewMode) => {
      const errorVisible = document.body.classList.contains(
        "sb-show-errordisplay",
      );
      const errorText = ["#error-message", "#error-stack"]
        .map((selector) =>
          document.querySelector(selector)?.textContent?.trim(),
        )
        .filter(Boolean)
        .join("\n");
      const rootSelector =
        viewMode === "docs" ? "#storybook-docs" : "#storybook-root";
      const root = document.querySelector(rootSelector);
      return {
        errorVisible,
        errorText,
        rootPresent: Boolean(root),
        bodyClass: document.body.className,
      };
    },
    entry.type === "docs" ? "docs" : "story",
  );

  if (state.errorVisible) {
    throw new Error(state.errorText || "Storybook displayed a render error");
  }
  if (!state.rootPresent) {
    throw new Error(`Storybook render root is missing (${state.bodyClass})`);
  }

  await page.evaluate(async () => {
    if (document.fonts?.ready) {
      await document.fonts.ready;
    }
    const pendingImages = Array.from(document.images).filter(
      (image) => !image.complete,
    );
    await Promise.all(
      pendingImages.map(
        (image) =>
          new Promise((resolve) => {
            const done = () => resolve();
            image.addEventListener("load", done, { once: true });
            image.addEventListener("error", done, { once: true });
            setTimeout(done, 2000);
          }),
      ),
    );
  });

  if (options.waitMs > 0) {
    await page.waitForTimeout(options.waitMs);
  }
}

function artifactName(index, total, entry) {
  const digits = Math.max(3, String(total).length);
  return `${String(index + 1).padStart(digits, "0")}-${sanitizeStoryId(entry.id)}.png`;
}

export async function captureStorybook(options) {
  options = { ...DEFAULT_OPTIONS, ...(options ?? {}) };
  const viewport = parseViewport(options.viewport);
  const outputRoot = path.resolve(options.output ?? defaultOutputPath());
  const screenshotRoot = path.join(outputRoot, "screenshots");
  const summaryPath = path.join(outputRoot, "summary.json");
  await prepareOutputDirectory(outputRoot);
  await fs.mkdir(screenshotRoot, { recursive: true });

  let previewServer = null;
  let browser = null;
  const startedAt = new Date();
  const summary = {
    target: "web-storybook",
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    status: "running",
    outputRoot,
    summaryPath,
    baseUrl: null,
    options: {
      viewport,
      fullPage: options.fullPage,
      includeDocs: options.includeDocs,
      storyPrefix: options.storyPrefix,
      storyIds: options.storyIds,
      groups: options.groups,
      listGroups: options.listGroups,
      listStories: options.listStories,
      jsonOutput: options.jsonOutput,
      limit: options.limit,
      waitMs: options.waitMs,
      timeoutMs: options.timeoutMs,
    },
    expected: 0,
    captured: 0,
    failed: 0,
    retryStoryIds: [],
    artifacts: [],
  };

  try {
    if (!options.baseUrl) {
      await fs.access(path.join(staticRoot, "index.json"));
      previewServer = await startStaticPreview();
    }
    const baseUrl = options.baseUrl ?? previewServer.baseUrl;
    summary.baseUrl = baseUrl;

    const storyIndex = await loadStoryIndex(baseUrl, options.timeoutMs);
    const entries = selectStoryEntries(storyIndex, options);
    summary.expected = entries.length;
    if (entries.length === 0) {
      throw new Error(
        "No Storybook entries matched the requested story prefix or groups",
      );
    }

    const { chromium } = await import("@playwright/test");
    browser = await chromium.launch({ headless: true });
    const context = await browser.newContext({
      viewport: { width: viewport.width, height: viewport.height },
      colorScheme: "light",
      reducedMotion: "reduce",
      serviceWorkers: "block",
    });
    const page = await context.newPage();
    let diagnostics = null;
    page.on("console", (message) => {
      if (diagnostics && message.type() === "error") {
        diagnostics.consoleErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => {
      diagnostics?.pageErrors.push(error.message);
    });
    page.on("requestfailed", (request) => {
      diagnostics?.requestFailures.push({
        url: request.url(),
        error: request.failure()?.errorText ?? "request failed",
      });
    });

    for (let index = 0; index < entries.length; index += 1) {
      const entry = entries[index];
      const filename = artifactName(index, entries.length, entry);
      const outputPath = path.join(screenshotRoot, filename);
      const url = buildStoryUrl(baseUrl, entry);
      diagnostics = { consoleErrors: [], pageErrors: [], requestFailures: [] };
      const artifact = {
        id: entry.id,
        title: entry.title,
        name: entry.name,
        type: entry.type,
        url,
        outputPath,
        status: "running",
        diagnostics,
      };
      summary.artifacts.push(artifact);

      try {
        await page.goto(url, {
          waitUntil: "domcontentloaded",
          timeout: options.timeoutMs,
        });
        await waitForStory(page, entry, options);
        await page.screenshot({
          path: outputPath,
          fullPage: options.fullPage,
          animations: "disabled",
        });
        artifact.png = readPngMetadata(await fs.readFile(outputPath));
        artifact.status = "captured";
        summary.captured += 1;
        console.log(
          `[${index + 1}/${entries.length}] captured ${entry.id} (${artifact.png.width}x${artifact.png.height})`,
        );
      } catch (error) {
        artifact.status = "failed";
        artifact.error = error instanceof Error ? error.message : String(error);
        summary.failed += 1;
        console.error(
          `[${index + 1}/${entries.length}] failed ${entry.id}: ${artifact.error}`,
        );
      }
    }

    await context.close();
    summary.status = summary.failed === 0 ? "passed" : "partial";
  } catch (error) {
    summary.status = "failed";
    summary.error = error instanceof Error ? error.message : String(error);
    if (/Executable doesn't exist|browserType\.launch/i.test(summary.error)) {
      summary.guidance =
        "Install the Playwright Chromium browser with: pnpm --filter @noquitlingo/web exec playwright install chromium";
    }
  } finally {
    await browser?.close().catch(() => {});
    await previewServer?.close().catch(() => {});
    summary.retryStoryIds = summary.artifacts
      .filter((artifact) => artifact.status === "failed")
      .map((artifact) => artifact.id);
    summary.finishedAt = new Date().toISOString();
    summary.durationMs = Date.now() - startedAt.getTime();
    await fs.writeFile(
      summaryPath,
      `${JSON.stringify(summary, null, 2)}\n`,
      "utf8",
    );
  }

  return summary;
}

function usage() {
  return `Usage: node ./scripts/capture-storybook.mjs [options]

Options:
  --output <dir>            Empty output directory (default: OS temp directory)
  --base-url <url>          Reuse a running Storybook instead of static preview
  --viewport <preset>      desktop, mobile, or WIDTHxHEIGHT (default: desktop)
  --full-page              Capture the complete scrollable story (default)
  --viewport-only          Capture only the viewport
  --include-docs           Include generated Docs entries as well as stories
  --story-prefix <prefix>  Capture only matching Story IDs
  --story-id <id>          Capture one exact Story ID (repeatable)
  --group <title>          Capture a Storybook title group (repeatable)
  --list-groups            List available title groups without capturing
  --list-stories           List the selected entries without capturing
  --json                   Emit JSON when used with a listing option
  --limit <count>          Limit the selected entries (useful for a probe)
  --wait-ms <ms>           Extra post-render wait (default: 300)
  --timeout-ms <ms>        Per-navigation timeout (default: 15000)
`;
}

async function runCli() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }

  if (options.jsonOutput && !options.listGroups && !options.listStories) {
    throw new Error(
      "--json is only supported together with --list-groups or --list-stories",
    );
  }
  if (options.listGroups && options.listStories) {
    throw new Error("Choose only one of --list-groups or --list-stories");
  }

  if (options.listGroups || options.listStories) {
    const listing = await discoverStorybookGroups(options);
    if (options.listGroups) {
      process.stdout.write(
        formatStoryGroups(listing.groups, { json: options.jsonOutput }),
      );
    }
    if (options.listStories) {
      const entries = selectStoryEntries(
        {
          entries: Object.fromEntries(
            listing.entries.map((entry) => [entry.id, entry]),
          ),
        },
        options,
      );
      process.stdout.write(
        formatStoryEntries(entries, { json: options.jsonOutput }),
      );
    }
    return;
  }

  const summary = await captureStorybook(options);
  console.log(`Summary: ${summary.summaryPath}`);
  console.log(
    `Captured ${summary.captured}/${summary.expected}; failed ${summary.failed}`,
  );
  if (summary.status !== "passed") {
    if (summary.error) console.error(summary.error);
    if (summary.guidance) console.error(summary.guidance);
    process.exitCode = 1;
  }
}

const isCli = process.argv[1]
  ? pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url
  : false;

if (isCli) {
  runCli().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
