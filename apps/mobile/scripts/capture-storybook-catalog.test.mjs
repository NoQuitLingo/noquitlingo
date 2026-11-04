import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { finished } from "node:stream/promises";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

import {
  analyzeCaptureFailure,
  buildDesignSystemUrl,
  buildDevClientUrl,
  buildMetroStartArgs,
  captureStorybookCatalog,
  defaultCatalogOutputPath,
  isWirelessSerial,
  latestMetroLogSequence,
  needsAdbDaemonRestart,
  parseArgs,
  parseReverseMappings,
  recoverEnvironment,
  recoverEnvironmentWithinBudget,
  restartOwnedMetro,
  shouldRestartOwnedMetro,
} from "./capture-storybook-catalog.mjs";
import {
  assertResumeCompatible,
  buildContactSheetSvg,
  CATALOG_MANIFEST_NAME,
  classifyStoryEntries,
  createCatalogManifest,
  getPendingStoryIds,
  markInvalidArtifactsPending,
  mergeCaptureAttempt,
  nextAttemptNumber,
  verifyCatalogArtifacts,
  writeCatalogReports,
} from "./storybook-catalog.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const storyRoot = path.resolve(scriptDir, "../src/storybook");
const taxonomyPath = path.join(scriptDir, "storybook-catalog-taxonomy.json");

const miniTaxonomy = {
  version: 1,
  categories: [
    {
      folder: "00-reading",
      label: "Reading",
      groups: ["Patterns/Mobile/Reading"],
    },
  ],
};

function commandResult(stdout = "", overrides = {}) {
  return {
    ok: true,
    exitCode: 0,
    stdout,
    stderr: "",
    errorCode: null,
    ...overrides,
  };
}

function pngBuffer(width, height) {
  const buffer = Buffer.alloc(24);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buffer, 0);
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

async function listStoryFiles(directory) {
  const files = [];
  for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...(await listStoryFiles(entryPath)));
    if (entry.isFile() && /\.stories\.(?:tsx?|jsx?)$/.test(entry.name)) {
      files.push(entryPath);
    }
  }
  return files;
}

function createManifest(outputRoot, entries = null) {
  return createCatalogManifest({
    outputRoot,
    entries: entries ?? [
      {
        id: "patterns-mobile-reading--ready",
        title: "Patterns/Mobile/Reading",
        name: "Ready",
        type: "story",
      },
    ],
    taxonomy: miniTaxonomy,
    options: { trees: false },
    runtime: { deviceId: "test-device" },
  });
}

async function resumeCatalogWithIndex({
  recordedStory,
  liveEntries,
  originalOptions,
  resumeOptions = {},
}) {
  const outputRoot = await fs.mkdtemp(
    path.join(os.tmpdir(), "mobile-storybook-catalog-resume-"),
  );
  try {
    const manifest = createCatalogManifest({
      outputRoot,
      entries: [recordedStory],
      taxonomy: JSON.parse(await fs.readFile(taxonomyPath, "utf8")),
      options: {
        storyPrefix: null,
        storyIds: [],
        groups: [],
        limit: null,
        scale: 1,
        trees: false,
        ...originalOptions,
      },
      runtime: { deviceId: "test-ios-simulator" },
    });
    const story = manifest.stories[0];
    const screenshotPath = path.join(outputRoot, story.screenshotRelativePath);
    await fs.mkdir(path.dirname(screenshotPath), { recursive: true });
    await fs.writeFile(screenshotPath, pngBuffer(390, 844));
    story.status = "captured";
    manifest.captured = 1;
    manifest.missing = 0;
    await fs.writeFile(
      path.join(outputRoot, CATALOG_MANIFEST_NAME),
      JSON.stringify(manifest),
    );

    return await captureStorybookCatalog(
      { output: outputRoot, resume: true, ...resumeOptions },
      {
        probeMetro: async () => ({ ok: true }),
        delay: async () => {},
        runCommand: async (command, args) => {
          if (command === "xcrun" && args[1] === "openurl") {
            return commandResult();
          }
          if (command === "argent" && args[0] === "--version") {
            return commandResult("0.20.0\n");
          }
          if (command === "argent" && args[1] === "list-devices") {
            return commandResult(
              JSON.stringify({
                result: {
                  devices: [{ platform: "ios", udid: "test-ios-simulator" }],
                },
              }),
            );
          }
          if (command === "argent" && args[1] === "debugger-connect") {
            return commandResult(JSON.stringify({ result: { ok: true } }));
          }
          if (command === "argent" && args[1] === "debugger-status") {
            return commandResult(
              JSON.stringify({ result: { connected: true } }),
            );
          }
          if (command === "argent" && args[1] === "debugger-evaluate") {
            return commandResult(
              JSON.stringify({
                result: {
                  hasChannel: true,
                  hasStoryIndex: true,
                  storyIds: liveEntries.map((entry) => entry.id),
                  storyEntries: liveEntries,
                },
              }),
            );
          }
          throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
        },
      },
    );
  } finally {
    await fs.rm(outputRoot, { recursive: true, force: true });
  }
}

describe("Mobile Storybook catalog options and recovery", () => {
  it("parses orchestration, filtering, and capture options", () => {
    expect(
      parseArgs([
        "--",
        "--device",
        "emulator-5554",
        "--port",
        "9090",
        "--output",
        "C:/Temp/catalog",
        "--resume",
        "--group",
        "Patterns/Mobile/Reading",
        "--story-id",
        "patterns-mobile-reading--ready",
        "--limit",
        "2",
        "--max-recoveries",
        "3",
        "--runtime-timeout-ms",
        "90000",
        "--trees",
      ]),
    ).toMatchObject({
      device: "emulator-5554",
      port: 9090,
      output: "C:/Temp/catalog",
      resume: true,
      groups: ["Patterns/Mobile/Reading"],
      storyIds: ["patterns-mobile-reading--ready"],
      limit: 2,
      maxRecoveries: 3,
      runtimeTimeoutMs: 90000,
      trees: true,
    });
  });

  it("builds a timestamped Desktop path with a temp fallback", () => {
    const now = new Date("2026-09-13T03:26:49.000Z");
    expect(
      defaultCatalogOutputPath({
        now,
        homeDirectory: "/home/test",
        temporaryDirectory: "/tmp",
        desktopExists: true,
      }),
    ).toBe(
      path.join(
        "/home/test",
        "Desktop",
        "LumoraLingo-Mobile-Storybook-20260913T032649Z",
      ),
    );
    expect(
      defaultCatalogOutputPath({
        now,
        homeDirectory: "/home/test",
        temporaryDirectory: "/tmp",
        desktopExists: false,
      }),
    ).toBe(
      path.join(
        "/tmp",
        "lumoralingo-storybook",
        "LumoraLingo-Mobile-Storybook-20260913T032649Z",
      ),
    );
  });

  it("builds a Metro command reachable through Android reverse", () => {
    expect(
      latestMetroLogSequence(["metro-001.log", "metro-012.log", "notes.txt"]),
    ).toBe(12);
    expect(buildMetroStartArgs(8093)).toEqual([
      "exec",
      "expo",
      "start",
      "--dev-client",
      "--lan",
      "--port",
      "8093",
    ]);
    expect(buildMetroStartArgs(8093)).not.toContain("--localhost");
  });

  it("builds deterministic dev-client and Design System links", () => {
    expect(buildDevClientUrl("lumoralingo-mobile", 8081)).toBe(
      "exp+lumoralingo-mobile://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8081",
    );
    expect(buildDesignSystemUrl("lumoralingo")).toBe(
      "lumoralingo://debug/design-system",
    );
  });

  it("parses reverse mappings without depending on the transport column", () => {
    expect(
      parseReverseMappings(
        "device-1 tcp:8081 tcp:8081\nlocalabstract:foo localabstract:bar\n",
      ),
    ).toEqual([
      { local: "tcp:8081", remote: "tcp:8081" },
      { local: "localabstract:foo", remote: "localabstract:bar" },
    ]);
  });

  it("recognizes bounded ADB and Metro recovery signals", () => {
    expect(needsAdbDaemonRestart({ ok: false, errorCode: "TIMEOUT" })).toBe(
      true,
    );
    expect(needsAdbDaemonRestart({ ok: true })).toBe(false);
    expect(isWirelessSerial("192.0.2.10:37123")).toBe(true);
    expect(isWirelessSerial("adb-device._adb-tls-connect._tcp")).toBe(true);
    expect(isWirelessSerial("emulator-5554")).toBe(false);

    expect(
      analyzeCaptureFailure({
        preflight: {
          checks: [
            {
              name: "adb",
              status: "fail",
              detail: "adb devices failed: TIMEOUT",
            },
          ],
        },
      }),
    ).toMatchObject({ adb: true });
    expect(
      analyzeCaptureFailure(
        { infrastructureFailure: { detail: "CDP connection closed" } },
        "Error: EMFILE: too many open files",
      ),
    ).toMatchObject({ metro: true, runtime: true, emfile: true });
  });

  it("keeps a healthy owned Metro for a runtime-only CDP disconnect", () => {
    const analysis = analyzeCaptureFailure({
      infrastructureFailure: {
        detail: "[Tool:debugger-evaluate] CDP connection closed",
      },
    });

    expect(analysis).toMatchObject({ metro: false, runtime: true });
    expect(
      shouldRestartOwnedMetro({ ownership: "owned" }, { ok: true }, analysis),
    ).toBe(false);
    expect(
      shouldRestartOwnedMetro({ ownership: "owned" }, { ok: false }, analysis),
    ).toBe(true);
    expect(
      shouldRestartOwnedMetro(
        { ownership: "external" },
        { ok: false },
        { ...analysis, metro: true },
      ),
    ).toBe(false);
  });

  it("relaunches the runtime without restarting a healthy owned Metro", async () => {
    const diagnostics = { recoveries: [], adbCommands: [] };
    let openUrlCalls = 0;

    await recoverEnvironment({
      summary: {
        infrastructureFailure: {
          detail: "[Tool:debugger-evaluate] CDP connection closed",
        },
      },
      metroState: {
        ownership: "owned",
        active: { logPath: path.join(os.tmpdir(), "missing-metro.log") },
      },
      androidState: null,
      device: { platform: "ios", udid: "test-ios-simulator" },
      appConfig: {
        expo: {
          slug: "lumoralingo-mobile",
          scheme: "lumoralingo",
        },
      },
      options: {
        port: 8081,
        maxRecoveries: 3,
        runtimeTimeoutMs: 1000,
      },
      diagnostics,
      dependencies: {
        probeMetro: async () => ({ ok: true }),
        delay: async () => {},
        spawn: () => {
          throw new Error("Metro must not restart for a runtime-only failure");
        },
        runCommand: async (command, args) => {
          if (command === "xcrun") {
            openUrlCalls += 1;
            return commandResult();
          }
          if (command === "argent" && args[1] === "debugger-connect") {
            return commandResult(JSON.stringify({ result: { ok: true } }));
          }
          if (command === "argent" && args[1] === "debugger-status") {
            return commandResult(
              JSON.stringify({ result: { connected: true } }),
            );
          }
          if (command === "argent" && args[1] === "debugger-evaluate") {
            return commandResult(
              JSON.stringify({
                result: {
                  hasChannel: true,
                  hasStoryIndex: true,
                  storyIds: ["story-a"],
                },
              }),
            );
          }
          throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
        },
      },
    });

    expect(openUrlCalls).toBe(2);
    expect(diagnostics.recoveries).toEqual([
      expect.objectContaining({
        status: "passed",
        metroRestarted: false,
        metroRestartReason: null,
      }),
    ]);
  });

  it("waits for the retiring Metro endpoint before spawning its replacement", async () => {
    const outputRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "mobile-storybook-metro-restart-"),
    );
    await fs.mkdir(path.join(outputRoot, "diagnostics"), { recursive: true });
    const child = new EventEmitter();
    child.pid = 1234;
    child.stdout = null;
    child.stderr = null;
    child.kill = () => {};
    const events = [];
    let probeCount = 0;
    const state = {
      outputRoot,
      ownership: "owned",
      sequence: 0,
      active: { exited: true },
      instances: [],
    };

    try {
      await restartOwnedMetro(
        state,
        { port: 8081, metroTimeoutMs: 1000 },
        {
          probeMetro: async () => {
            probeCount += 1;
            if (probeCount === 1) {
              events.push("old-up");
              return { ok: true };
            }
            if (probeCount === 2) {
              events.push("down");
              return { ok: false };
            }
            events.push("new-up");
            return { ok: true };
          },
          delay: async () => {},
          spawn: () => {
            events.push("spawn");
            return child;
          },
          runCommand: async () => {
            throw new Error("No process command was expected");
          },
        },
      );

      expect(events).toEqual(["old-up", "down", "spawn", "new-up", "new-up"]);
    } finally {
      if (state.active?.exitPromise && !state.active.exited) {
        child.emit("close", 0, null);
        await state.active.exitPromise;
      }
      // Child close only calls log.end(); the async file open/close may still
      // be pending. Retain the directory until that owned stream is closed.
      if (state.active?.log) {
        await finished(state.active.log, { cleanup: true });
      }
      await fs.rm(outputRoot, { recursive: true, force: true });
    }
  });

  it("uses the remaining recovery budget after a transient setup failure", async () => {
    const diagnostics = { recoveries: [] };
    let calls = 0;
    let delays = 0;

    await recoverEnvironmentWithinBudget(
      {
        options: { maxRecoveries: 3 },
        diagnostics,
        dependencies: {
          delay: async () => {
            delays += 1;
          },
        },
      },
      async ({ diagnostics: currentDiagnostics }) => {
        calls += 1;
        currentDiagnostics.recoveries.push({
          number: calls,
          status: calls === 1 ? "failed" : "passed",
        });
        if (calls === 1) throw new Error("transient recovery failure");
      },
    );

    expect(calls).toBe(2);
    expect(delays).toBe(1);
  });
});

describe("Mobile Storybook catalog resume selection", () => {
  const recordedStory = {
    id: "patterns-mobile-reading-recovery-states--ready",
    title: "Patterns/Mobile/Reading Recovery States",
    name: "Ready",
    type: "story",
  };
  const addedStory = {
    ...recordedStory,
    id: "patterns-mobile-reading-recovery-states--retry",
    name: "Retry",
  };

  it.each([
    { scope: "full catalog", originalOptions: {} },
    {
      scope: "group",
      originalOptions: { groups: [recordedStory.title] },
    },
    {
      scope: "prefix",
      originalOptions: { storyPrefix: "patterns-mobile-reading-" },
    },
    {
      scope: "bounded selection whose first entry changed",
      originalOptions: { limit: 1 },
      addition: {
        ...recordedStory,
        id: "patterns-mobile-reading-recovery-states--loading",
        name: "Loading",
      },
    },
  ])(
    "rejects an added story in the original $scope despite narrower resume flags",
    async ({ originalOptions, addition = addedStory }) => {
      await expect(
        resumeCatalogWithIndex({
          recordedStory,
          liveEntries: [recordedStory, addition],
          originalOptions,
          resumeOptions: { storyIds: [recordedStory.id], limit: 1 },
        }),
      ).rejects.toThrow(/changed since this output was created/);
    },
  );

  it.each([
    {
      scope: "explicit-ID subset",
      originalOptions: { storyIds: [recordedStory.id] },
    },
    {
      scope: "bounded selection",
      originalOptions: { limit: 1 },
    },
    {
      scope: "group with an out-of-scope addition",
      originalOptions: { groups: [recordedStory.title] },
      addition: {
        id: "components-mobile-controls--ready",
        title: "Components/Mobile/Controls",
        name: "Ready",
        type: "story",
      },
    },
  ])(
    "preserves the original $scope despite broader resume flags",
    async ({ originalOptions, addition = addedStory }) => {
      const result = await resumeCatalogWithIndex({
        recordedStory,
        liveEntries: [recordedStory, addition],
        originalOptions,
        resumeOptions: { limit: 100 },
      });

      expect(result.manifest.status).toBe("passed");
      expect(result.manifest.options).toMatchObject(originalOptions);
      expect(result.manifest.stories.map((story) => story.id)).toEqual([
        recordedStory.id,
      ]);
      expect(result.reports.verification).toMatchObject({
        status: "passed",
        expected: 1,
        valid: 1,
      });
    },
  );
});

describe("Mobile Storybook catalog taxonomy and manifest", () => {
  it("discovers every registered story extension", async () => {
    const directory = await fs.mkdtemp(
      path.join(os.tmpdir(), "mobile-storybook-catalog-extensions-"),
    );
    const storyNames = [
      "fixture.stories.js",
      "fixture.stories.jsx",
      "fixture.stories.ts",
      "fixture.stories.tsx",
    ];
    try {
      await Promise.all(
        [...storyNames, "fixture.test.tsx", "fixture.stories.mdx"].map((name) =>
          fs.writeFile(path.join(directory, name), ""),
        ),
      );
      const files = await listStoryFiles(directory);
      expect(files.map((file) => path.basename(file)).sort()).toEqual(
        storyNames,
      );
    } finally {
      await fs.rm(directory, { recursive: true, force: true });
    }
  });

  it("covers every checked-in Mobile story group with ASCII metadata", async () => {
    const taxonomySource = await fs.readFile(taxonomyPath, "utf8");
    expect(taxonomySource).not.toMatch(/[^\x00-\x7f]/);
    const taxonomy = JSON.parse(taxonomySource);
    const files = await listStoryFiles(storyRoot);
    const entries = [];
    for (const filePath of files) {
      const source = await fs.readFile(filePath, "utf8");
      const match = /\btitle:\s*["']([^"']+)["']/.exec(source);
      expect(
        match,
        `Missing static Storybook title in ${filePath}`,
      ).not.toBeNull();
      entries.push({
        id: path.basename(filePath),
        title: match[1],
        type: "story",
      });
    }

    const classified = classifyStoryEntries(entries, taxonomy);
    expect(classified).toHaveLength(files.length);
    expect(new Set(classified.map((entry) => entry.categoryFolder)).size).toBe(
      15,
    );
  });

  it("fails closed when a live group is not classified", () => {
    expect(() =>
      classifyStoryEntries(
        [
          {
            id: "patterns-mobile-new--ready",
            title: "Patterns/Mobile/New Area",
            type: "story",
          },
        ],
        miniTaxonomy,
      ),
    ).toThrow(/does not cover the live index/);
  });

  it("creates canonical scenario paths and tracks pending IDs", () => {
    const manifest = createManifest("/tmp/catalog");
    expect(manifest.stories[0]).toMatchObject({
      categoryFolder: "00-reading",
      scenarioFolder: "Reading",
      status: "pending",
    });
    expect(manifest.stories[0].screenshotRelativePath).toContain(
      "00-reading/Reading/screenshots/",
    );
    expect(getPendingStoryIds(manifest)).toEqual([
      "patterns-mobile-reading--ready",
    ]);
  });

  it("rejects a changed live index during resume", () => {
    const manifest = createManifest("/tmp/catalog");
    expect(() =>
      assertResumeCompatible(
        manifest,
        [
          {
            id: "patterns-mobile-reading--changed",
            title: "Patterns/Mobile/Reading",
            name: "Changed",
            type: "story",
          },
        ],
        miniTaxonomy,
      ),
    ).toThrow(/changed since this output was created/);
  });

  it("selects the next unused attempt number from manifest and disk", () => {
    const manifest = createManifest("/tmp/catalog");
    manifest.attempts.push({ number: 2 });
    expect(nextAttemptNumber(manifest, ["001", "004", "notes"])).toBe(5);
  });
});

describe("Mobile Storybook catalog artifacts", () => {
  it("merges successful attempts into canonical scenario folders", async () => {
    const outputRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "mobile-storybook-catalog-merge-"),
    );
    try {
      const manifest = createManifest(outputRoot);
      const attemptRoot = path.join(outputRoot, "_attempts", "001");
      const screenshotPath = path.join(attemptRoot, "screenshots", "001.png");
      await fs.mkdir(path.dirname(screenshotPath), { recursive: true });
      await fs.writeFile(screenshotPath, pngBuffer(390, 844));

      const merged = await mergeCaptureAttempt({
        manifest,
        attemptNumber: 1,
        outputRoot,
        summary: {
          status: "passed",
          expected: 1,
          captured: 1,
          failed: 0,
          skipped: 0,
          summaryPath: path.join(attemptRoot, "summary.json"),
          artifacts: [
            {
              id: "patterns-mobile-reading--ready",
              status: "captured",
              outputPath: screenshotPath,
              warnings: [],
            },
          ],
        },
      });

      expect(merged).toEqual({ imported: true, captured: 1 });
      expect(manifest).toMatchObject({ captured: 1, missing: 0 });
      expect(getPendingStoryIds(manifest)).toEqual([]);
      await expect(
        fs.access(
          path.join(
            outputRoot,
            ...manifest.stories[0].screenshotRelativePath.split("/"),
          ),
        ),
      ).resolves.toBeUndefined();
    } finally {
      await fs.rm(outputRoot, { recursive: true, force: true });
    }
  });

  it("writes verification, summaries, contact sheets, and the gallery", async () => {
    const outputRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "mobile-storybook-catalog-report-"),
    );
    try {
      const manifest = createManifest(outputRoot);
      const attemptRoot = path.join(outputRoot, "_attempts", "001");
      const screenshotPath = path.join(attemptRoot, "screenshots", "001.png");
      await fs.mkdir(path.dirname(screenshotPath), { recursive: true });
      await fs.writeFile(screenshotPath, pngBuffer(390, 844));
      await mergeCaptureAttempt({
        manifest,
        attemptNumber: 1,
        outputRoot,
        summary: {
          status: "passed",
          expected: 1,
          captured: 1,
          failed: 0,
          skipped: 0,
          summaryPath: path.join(attemptRoot, "summary.json"),
          artifacts: [
            {
              id: "patterns-mobile-reading--ready",
              status: "captured",
              outputPath: screenshotPath,
              warnings: [],
            },
          ],
        },
      });

      const reports = await writeCatalogReports({
        manifest,
        outputRoot,
        taxonomy: miniTaxonomy,
      });
      expect(reports.verification).toMatchObject({
        status: "passed",
        expected: 1,
        valid: 1,
        dimensionSets: [{ size: "390x844", count: 1 }],
      });
      expect(reports.contactSheets).toHaveLength(1);
      for (const relativePath of [
        "index.html",
        "README.md",
        "artifact-index.json",
        "verification.json",
        "00-reading/summary.json",
        "00-reading/Reading/summary.json",
        "contact-sheets/00-reading-01.svg",
      ]) {
        await expect(
          fs.access(path.join(outputRoot, ...relativePath.split("/"))),
        ).resolves.toBeUndefined();
      }
      expect(
        await fs.readFile(path.join(outputRoot, "index.html"), "utf8"),
      ).toContain("Machine checks do not constitute visual approval");
    } finally {
      await fs.rm(outputRoot, { recursive: true, force: true });
    }
  });

  it("keeps stories pending when requested accessibility trees are absent", async () => {
    const outputRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "mobile-storybook-catalog-tree-"),
    );
    try {
      const manifest = createCatalogManifest({
        outputRoot,
        entries: [
          {
            id: "patterns-mobile-reading--ready",
            title: "Patterns/Mobile/Reading",
            name: "Ready",
            type: "story",
          },
        ],
        taxonomy: miniTaxonomy,
        options: { trees: true },
        runtime: { deviceId: "test-device" },
      });
      const attemptRoot = path.join(outputRoot, "_attempts", "001");
      const screenshotPath = path.join(attemptRoot, "screenshots", "001.png");
      await fs.mkdir(path.dirname(screenshotPath), { recursive: true });
      await fs.writeFile(screenshotPath, pngBuffer(390, 844));
      await mergeCaptureAttempt({
        manifest,
        attemptNumber: 1,
        outputRoot,
        summary: {
          status: "passed",
          expected: 1,
          captured: 1,
          failed: 0,
          skipped: 0,
          summaryPath: path.join(attemptRoot, "summary.json"),
          artifacts: [
            {
              id: "patterns-mobile-reading--ready",
              status: "captured",
              outputPath: screenshotPath,
              treePath: null,
              warnings: [],
            },
          ],
        },
      });
      expect(manifest).toMatchObject({ captured: 0, missing: 1 });
      expect(getPendingStoryIds(manifest)).toEqual([
        "patterns-mobile-reading--ready",
      ]);
    } finally {
      await fs.rm(outputRoot, { recursive: true, force: true });
    }
  });

  it("fails verification when expected screenshots are missing", async () => {
    const outputRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "mobile-storybook-catalog-missing-"),
    );
    try {
      const verification = await verifyCatalogArtifacts(
        createManifest(outputRoot),
        outputRoot,
      );
      expect(verification).toMatchObject({
        status: "failed",
        missingStoryIds: ["patterns-mobile-reading--ready"],
      });
      const manifest = createManifest(outputRoot);
      manifest.stories[0].status = "captured";
      manifest.captured = 1;
      manifest.missing = 0;
      expect(markInvalidArtifactsPending(manifest, verification)).toEqual([
        "patterns-mobile-reading--ready",
      ]);
      expect(manifest).toMatchObject({ captured: 0, missing: 1 });
    } finally {
      await fs.rm(outputRoot, { recursive: true, force: true });
    }
  });

  it("builds a deterministic contact sheet with relative image links", () => {
    const outputRoot = path.resolve("C:/Temp/catalog");
    const manifest = createManifest(outputRoot);
    const sheetPath = path.join(
      outputRoot,
      "contact-sheets",
      "00-reading-01.svg",
    );
    const svg = buildContactSheetSvg({
      title: "Reading (1/1)",
      stories: manifest.stories,
      outputRoot,
      contactSheetPath: sheetPath,
    });
    expect(svg).toContain("Reading (1/1)");
    expect(svg).toContain("../00-reading/Reading/screenshots/");
    expect(svg).toContain("Machine-generated review index");
  });
});
