import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";

import { describe, expect, it } from "vitest";

import {
  captureMobileStorybook,
  extractEvaluationResult,
  hasAdbReverse,
  isInfrastructureFailure,
  parseAndroidScreenState,
  parseArgentJson,
  parseAdbDevices,
  parseArgs,
  preflightMobileStorybook,
  prepareOutputDirectory,
  selectArgentDevice,
  STORYBOOK_RUNTIME_EXPRESSION,
} from "./capture-storybook.mjs";
import { listStoryGroups } from "../../../scripts/storybook-groups.mjs";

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

describe("capture-storybook mobile runner", () => {
  it("parses capture and preflight options", () => {
    expect(
      parseArgs([
        "--",
        "--device",
        "emulator-5554",
        "--story-prefix",
        "patterns-mobile-reading-",
        "--story-id",
        "patterns-mobile-reading--focused",
        "--group",
        "Patterns/Mobile/Reading",
        "--group",
        "Foundations",
        "--scale",
        "0.5",
        "--trees",
        "--preflight-only",
      ]),
    ).toMatchObject({
      device: "emulator-5554",
      storyPrefix: "patterns-mobile-reading-",
      storyIds: ["patterns-mobile-reading--focused"],
      groups: ["Patterns/Mobile/Reading", "Foundations"],
      scale: 0.5,
      trees: true,
      preflightOnly: true,
    });
  });

  it("accepts a bounded story-selection timeout", () => {
    expect(parseArgs(["--selection-timeout-ms", "5000"])).toMatchObject({
      selectionTimeoutMs: 5000,
    });
  });

  it("parses group listing output mode", () => {
    expect(parseArgs(["--list-groups", "--json"])).toMatchObject({
      listGroups: true,
      jsonOutput: true,
    });
  });

  it("selects ready phone devices and excludes TV targets", () => {
    const android = {
      platform: "android",
      serial: "emulator-5554",
      state: "device",
    };
    expect(
      selectArgentDevice({
        devices: [
          {
            platform: "android",
            serial: "tv",
            state: "device",
            runtimeKind: "tv",
          },
          android,
        ],
      }),
    ).toEqual(android);
    expect(
      selectArgentDevice({
        result: {
          devices: [
            {
              platform: "Android",
              serial: "wrapped-device",
              state: "ONLINE",
              runtimeKind: "mobile",
            },
          ],
        },
      }),
    ).toMatchObject({ serial: "wrapped-device" });
    expect(
      selectArgentDevice(
        {
          devices: [
            {
              platform: "android",
              serial: "offline-device",
              state: "offline",
            },
          ],
        },
        "offline-device",
      ),
    ).toBeNull();
  });

  it("parses adb device and reverse state", () => {
    expect(
      parseAdbDevices("List of devices attached\nemulator-5554\tdevice\n"),
    ).toEqual([{ serial: "emulator-5554", state: "device" }]);
    expect(hasAdbReverse("emulator-5554 tcp:8081 tcp:8081\n", 8081)).toBe(true);
    expect(hasAdbReverse("", 8081)).toBe(false);
    expect(
      parseAndroidScreenState(`
        showing=true
        screenState=SCREEN_STATE_OFF
        interactiveState=INTERACTIVE_STATE_SLEEP
      `),
    ).toEqual({ detected: true, locked: true, interactive: false });
    expect(
      parseAndroidScreenState(`
        showing=false
        screenState=SCREEN_STATE_ON
        interactiveState=INTERACTIVE_STATE_AWAKE
      `),
    ).toEqual({ detected: true, locked: false, interactive: true });
  });

  it("bounds every Android preflight probe", async () => {
    const adbCalls = [];
    const report = await preflightMobileStorybook(
      parseArgs(["--preflight-only"]),
      {
        runCommand: async (command, args, commandOptions) => {
          if (command === "argent" && args[0] === "--version") {
            return commandResult("0.25.0");
          }
          if (command === "argent" && args[1] === "list-devices") {
            return commandResult(
              JSON.stringify({
                devices: [
                  {
                    platform: "android",
                    serial: "emulator-5554",
                    state: "device",
                  },
                ],
              }),
            );
          }
          if (command === "adb") {
            adbCalls.push({ args, commandOptions });
            if (args[0] === "version") return commandResult("adb 1.0.41");
            if (args[0] === "devices") {
              return commandResult(
                "List of devices attached\nemulator-5554\tdevice\n",
              );
            }
            if (args.includes("dumpsys")) {
              return commandResult(
                "showing=false\nscreenState=SCREEN_STATE_ON\ninteractiveState=INTERACTIVE_STATE_AWAKE\n",
              );
            }
            if (args.includes("--list")) {
              return commandResult("emulator-5554 tcp:8081 tcp:8081\n");
            }
          }
          throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
        },
        probeMetro: async () => ({ ok: false, error: "not running" }),
      },
    );

    expect(report.ok).toBe(false);
    expect(adbCalls).toHaveLength(4);
    expect(
      adbCalls.every((call) => call.commandOptions?.timeoutMs === 10000),
    ).toBe(true);
  });

  it("extracts the JSON-serializable result returned by Argent", () => {
    expect(extractEvaluationResult({ result: { hasChannel: true } })).toEqual({
      hasChannel: true,
    });
  });

  it("accepts diagnostic prefixes and nested serialized Argent JSON", () => {
    expect(
      parseArgentJson(
        '[debug] connecting\n{"result":"{\\"connected\\":true}"}\n',
      ),
    ).toEqual({ result: '{"connected":true}' });
    expect(extractEvaluationResult({ result: '{"connected":true}' })).toEqual({
      connected: true,
    });
  });

  it("classifies lost runtime connections as infrastructure failures", () => {
    expect(
      isInfrastructureFailure("[Tool:debugger-evaluate] CDP connection closed"),
    ).toBe(true);
    expect(
      isInfrastructureFailure(
        "Service dependency failed: Metro at port 8081 has no CDP targets",
      ),
    ).toBe(true);
    expect(isInfrastructureFailure("adb: device unauthorized")).toBe(true);
    expect(isInfrastructureFailure("WebSocket is not open")).toBe(true);
    expect(isInfrastructureFailure("TIMEOUT")).toBe(true);
    expect(isInfrastructureFailure("EMFILE: too many open files")).toBe(true);
    expect(isInfrastructureFailure("story fixture threw an Error")).toBe(false);
  });

  it("keeps the runtime probe safe for Windows command-line shims", () => {
    expect(STORYBOOK_RUNTIME_EXPRESSION).not.toMatch(/[\r\n]/);
  });

  it("reads Storybook indexes exposed as either objects or Maps", () => {
    const evaluate = (entries) =>
      vm.runInNewContext(STORYBOOK_RUNTIME_EXPRESSION, {
        globalThis: {
          view: {
            _channel: { emit() {} },
            _storyIndex: { entries },
            _preview: {
              currentSelection: {
                storyId: "patterns-mobile-reading--loading",
              },
            },
          },
        },
      });

    expect(
      evaluate({
        "components-mobile-button--default": {},
        "patterns-mobile-reading--loading": {},
      }),
    ).toMatchObject({
      hasChannel: true,
      hasStoryIndex: true,
      storyEntries: [
        {
          id: "components-mobile-button--default",
          title: null,
          name: null,
          type: "story",
        },
        {
          id: "patterns-mobile-reading--loading",
          title: null,
          name: null,
          type: "story",
        },
      ],
      storyIds: [
        "components-mobile-button--default",
        "patterns-mobile-reading--loading",
      ],
    });
    expect(
      evaluate(
        new Map([
          ["components-mobile-button--default", {}],
          ["patterns-mobile-reading--loading", {}],
        ]),
      ),
    ).toMatchObject({
      hasChannel: true,
      hasStoryIndex: true,
      storyEntries: [
        {
          id: "components-mobile-button--default",
          title: null,
          name: null,
          type: "story",
        },
        {
          id: "patterns-mobile-reading--loading",
          title: null,
          name: null,
          type: "story",
        },
      ],
      storyIds: [
        "components-mobile-button--default",
        "patterns-mobile-reading--loading",
      ],
    });
  });

  it("groups runtime entries by Storybook title", () => {
    expect(
      listStoryGroups([
        {
          id: "reading",
          type: "story",
          title: "Patterns/Mobile/Reading",
        },
        {
          id: "review",
          type: "story",
          title: "Patterns/Mobile/Reading/Review",
        },
      ]),
    ).toEqual([
      {
        path: "Patterns",
        stories: 2,
        docs: 0,
        total: 2,
      },
      {
        path: "Patterns/Mobile",
        stories: 2,
        docs: 0,
        total: 2,
      },
      { path: "Patterns/Mobile/Reading", stories: 2, docs: 0, total: 2 },
      {
        path: "Patterns/Mobile/Reading/Review",
        stories: 1,
        docs: 0,
        total: 1,
      },
    ]);
  });

  it("preserves group and legacy kind metadata from the runtime index", () => {
    const evaluate = (entries) =>
      vm.runInNewContext(STORYBOOK_RUNTIME_EXPRESSION, {
        globalThis: {
          view: {
            _channel: { emit() {} },
            _storyIndex: { entries },
          },
        },
      });

    expect(
      evaluate({
        "legacy-story": {
          kind: "Patterns/Mobile/Legacy",
          name: "Default",
          type: "story",
        },
        "group-story": {
          group: "Patterns/Mobile/Grouped",
          name: "Default",
          type: "story",
        },
      }).storyEntries,
    ).toEqual([
      {
        id: "legacy-story",
        title: "Patterns/Mobile/Legacy",
        group: "Patterns/Mobile/Legacy",
        name: "Default",
        type: "story",
      },
      {
        id: "group-story",
        title: null,
        group: "Patterns/Mobile/Grouped",
        name: "Default",
        type: "story",
      },
    ]);
  });

  it("stops early with an installation hint when Argent is missing", async () => {
    const report = await preflightMobileStorybook(
      parseArgs(["--preflight-only"]),
      {
        runCommand: async () =>
          commandResult("", { ok: false, exitCode: null, errorCode: "ENOENT" }),
        probeMetro: async () => ({ ok: false }),
      },
    );

    expect(report.ok).toBe(false);
    expect(report.checks).toEqual([
      expect.objectContaining({
        name: "argent",
        status: "fail",
        guidance: expect.stringContaining("PATH"),
      }),
    ]);
  });

  it("uses capabilities instead of the version number and reports a stopped AVD", async () => {
    const report = await preflightMobileStorybook(
      parseArgs(["--preflight-only"]),
      {
        runCommand: async (command, args) => {
          if (command === "argent" && args[0] === "--version") {
            return commandResult("", {
              ok: false,
              exitCode: 1,
              stderr: "unknown option --version\n",
            });
          }
          return commandResult(
            JSON.stringify({ devices: [], avds: [{ name: "Pixel_9" }] }),
          );
        },
        probeMetro: async () => ({ ok: false }),
      },
    );

    expect(report.ok).toBe(false);
    expect(report.checks[0]).toEqual(
      expect.objectContaining({ name: "argent", status: "warn" }),
    );
    expect(report.checks.at(-1)).toEqual(
      expect.objectContaining({
        name: "device-discovery",
        status: "fail",
        guidance: expect.stringContaining('boot-device --avdName "Pixel_9"'),
      }),
    );
  });

  it("retries Argent discovery once when ADB proves a ready device exists", async () => {
    let argentListCalls = 0;
    const report = await preflightMobileStorybook(
      parseArgs(["--preflight-only"]),
      {
        runCommand: async (command, args) => {
          if (command === "argent" && args[0] === "--version") {
            return commandResult("current\n");
          }
          if (command === "argent" && args[1] === "list-devices") {
            argentListCalls += 1;
            return commandResult(
              JSON.stringify({
                devices:
                  argentListCalls === 1
                    ? []
                    : [
                        {
                          platform: "android",
                          serial: "wireless-device",
                          state: "device",
                          model: "Pixel",
                        },
                      ],
                avds: [],
              }),
            );
          }
          if (command === "adb" && args[0] === "devices") {
            return commandResult(
              "List of devices attached\nwireless-device\tdevice\n",
            );
          }
          if (command === "adb" && args[0] === "version") {
            return commandResult("", {
              ok: false,
              exitCode: 1,
              stderr: "stop after discovery",
            });
          }
          throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
        },
        probeMetro: async () => {
          throw new Error(
            "Metro should not be probed after the forced ADB stop",
          );
        },
      },
    );

    expect(argentListCalls).toBe(2);
    expect(report.device).toMatchObject({
      serial: "wireless-device",
      model: "Pixel",
    });
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        name: "device-discovery",
        status: "pass",
        detail: expect.stringContaining("retrying Argent"),
      }),
    );
  });

  it("falls back to a healthy ADB device when Argent repeatedly returns an empty list", async () => {
    let argentListCalls = 0;
    const report = await preflightMobileStorybook(
      parseArgs(["--preflight-only"]),
      {
        runCommand: async (command, args) => {
          if (command === "argent" && args[0] === "--version") {
            return commandResult("current\n");
          }
          if (command === "argent" && args[1] === "list-devices") {
            argentListCalls += 1;
            return commandResult(JSON.stringify({ devices: [], avds: [] }));
          }
          if (command === "adb" && args[0] === "devices") {
            return commandResult(
              "List of devices attached\nwireless-device\tdevice\n",
            );
          }
          if (command === "adb" && args[0] === "version") {
            return commandResult("", {
              ok: false,
              exitCode: 1,
              stderr: "stop after discovery",
            });
          }
          throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
        },
        probeMetro: async () => {
          throw new Error(
            "Metro should not be probed after the forced ADB stop",
          );
        },
      },
    );

    expect(argentListCalls).toBe(2);
    expect(report.deviceId).toBe("wireless-device");
    expect(report.checks).toContainEqual(
      expect.objectContaining({
        name: "device-discovery",
        status: "warn",
        detail: expect.stringContaining("ADB fallback"),
      }),
    );
  });

  it("does not reclassify an Argent-identified Android TV through the ADB fallback", async () => {
    let argentListCalls = 0;
    const report = await preflightMobileStorybook(
      parseArgs(["--preflight-only"]),
      {
        runCommand: async (command, args) => {
          if (command === "argent" && args[0] === "--version") {
            return commandResult("current\n");
          }
          if (command === "argent" && args[1] === "list-devices") {
            argentListCalls += 1;
            return commandResult(
              JSON.stringify({
                devices: [
                  {
                    platform: "android",
                    serial: "android-tv",
                    state: "device",
                    runtimeKind: "tv",
                  },
                ],
                avds: [],
              }),
            );
          }
          if (command === "adb" && args[0] === "devices") {
            return commandResult(
              "List of devices attached\nandroid-tv\tdevice\n",
            );
          }
          throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
        },
        probeMetro: async () => {
          throw new Error("Metro should not be probed without a phone target");
        },
      },
    );

    expect(argentListCalls).toBe(1);
    expect(report.device).toBeNull();
    expect(report.checks.at(-1)).toEqual(
      expect.objectContaining({
        name: "device-discovery",
        status: "fail",
      }),
    );
  });

  it("reports the concrete ADB authorization state before runtime probes", async () => {
    const report = await preflightMobileStorybook(
      parseArgs(["--preflight-only"]),
      {
        runCommand: async (command, args) => {
          if (command === "argent" && args[0] === "--version") {
            return commandResult("current\n");
          }
          if (command === "argent" && args[1] === "list-devices") {
            return commandResult(
              JSON.stringify({
                devices: [
                  {
                    platform: "android",
                    serial: "physical-device",
                    state: "device",
                  },
                ],
              }),
            );
          }
          if (command === "adb" && args[0] === "version") {
            return commandResult("Android Debug Bridge\n");
          }
          if (command === "adb" && args[0] === "devices") {
            return commandResult(
              "List of devices attached\nphysical-device\tunauthorized\n",
            );
          }
          throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
        },
        probeMetro: async () => {
          throw new Error("Metro should not be probed before ADB is ready");
        },
      },
    );

    expect(report.ok).toBe(false);
    expect(report.checks.at(-1)).toEqual(
      expect.objectContaining({
        name: "adb",
        status: "fail",
        detail: expect.stringContaining('state "unauthorized"'),
        guidance: expect.stringContaining("authorization prompt"),
      }),
    );
  });

  it("passes every detectable prerequisite and retains manual-state guidance", async () => {
    const options = parseArgs([
      "--preflight-only",
      "--story-prefix",
      "patterns-mobile-reading-",
      "--group",
      "Patterns/Mobile/Reading",
    ]);
    const report = await preflightMobileStorybook(options, {
      runCommand: async (command, args) => {
        if (command === "argent" && args[0] === "--version") {
          return commandResult("0.20.0\n");
        }
        if (command === "adb" && args[0] === "version") {
          return commandResult("Android Debug Bridge version 1.0.41\n");
        }
        if (command === "adb" && args[0] === "devices") {
          return commandResult(
            "List of devices attached\nemulator-5554\tdevice\n",
          );
        }
        if (command === "adb" && args.includes("--list")) {
          return commandResult("emulator-5554 tcp:8081 tcp:8081\n");
        }
        if (command === "adb" && args.includes("dumpsys")) {
          return commandResult(
            "showing=false\nscreenState=SCREEN_STATE_ON\ninteractiveState=INTERACTIVE_STATE_AWAKE\n",
          );
        }
        if (command === "argent" && args[1] === "list-devices") {
          return commandResult(
            JSON.stringify({
              result: {
                devices: [
                  {
                    platform: "android",
                    serial: "emulator-5554",
                    state: "device",
                  },
                ],
                avds: [],
              },
            }),
          );
        }
        if (command === "argent" && args[1] === "debugger-status") {
          return commandResult(
            JSON.stringify({
              result: {
                status: "CONNECTED",
                connected: false,
                appName: "NoQuitLingo",
              },
            }),
          );
        }
        if (command === "argent" && args[1] === "debugger-evaluate") {
          return commandResult(
            JSON.stringify({
              result: {
                hasChannel: true,
                hasStoryIndex: true,
                storyIds: [
                  "components-mobile-button--default",
                  "patterns-mobile-reading--loading",
                ],
                storyEntries: [
                  {
                    id: "components-mobile-button--default",
                    title: "Components/Mobile/Button",
                    name: "Default",
                    type: "story",
                  },
                  {
                    id: "patterns-mobile-reading--loading",
                    title: "Patterns/Mobile/Reading",
                    name: "Loading",
                    type: "story",
                  },
                ],
              },
            }),
          );
        }
        throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
      },
      probeMetro: async () => ({
        ok: true,
        status: 200,
        body: "packager-status:running",
      }),
    });

    expect(report.ok).toBe(true);
    expect(report.storyIds).toEqual(["patterns-mobile-reading--loading"]);
    expect(report.checks).toContainEqual(
      expect.objectContaining({ name: "fixture-state", status: "manual" }),
    );
  });

  it("writes a blocked summary when Argent returns malformed JSON", async () => {
    const outputRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "noquitlingo-mobile-storybook-test-"),
    );
    try {
      const summary = await captureMobileStorybook(
        parseArgs(["--preflight-only", "--output", outputRoot]),
        {
          runCommand: async (command, args) => {
            if (command === "argent" && args[0] === "--version") {
              return commandResult("0.20.0\n");
            }
            if (command === "argent" && args[1] === "list-devices") {
              return commandResult(
                JSON.stringify({
                  devices: [
                    {
                      platform: "ios",
                      udid: "test-ios-simulator",
                      state: "booted",
                    },
                  ],
                  avds: [],
                }),
              );
            }
            if (command === "argent" && args[1] === "debugger-status") {
              return commandResult("not-json");
            }
            throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
          },
          probeMetro: async () => ({
            ok: true,
            status: 200,
            body: "packager-status:running",
          }),
        },
      );

      expect(summary.status).toBe("blocked");
      expect(summary.preflight.checks.at(-1)).toEqual(
        expect.objectContaining({
          name: "runtime",
          status: "fail",
          detail: expect.stringContaining("valid JSON"),
        }),
      );
      await expect(
        fs.readFile(path.join(outputRoot, "summary.json"), "utf8"),
      ).resolves.toContain('"status": "blocked"');
    } finally {
      await fs.rm(outputRoot, { recursive: true, force: true });
    }
  });

  it("verifies the active story before saving a screenshot", async () => {
    const outputRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "noquitlingo-mobile-storybook-test-"),
    );
    const storyId = "patterns-mobile-reading--loading";
    try {
      const summary = await captureMobileStorybook(
        parseArgs([
          "--output",
          outputRoot,
          "--wait-ms",
          "0",
          "--screen-idle",
          "--trees",
        ]),
        {
          runCommand: async (command, args) => {
            if (command === "argent" && args[0] === "--version") {
              return commandResult("0.20.0\n");
            }
            if (command === "argent" && args[1] === "list-devices") {
              return commandResult(
                JSON.stringify({
                  devices: [
                    {
                      platform: "ios",
                      udid: "test-ios-simulator",
                      state: "booted",
                    },
                  ],
                  avds: [],
                }),
              );
            }
            if (command === "argent" && args[1] === "debugger-status") {
              return commandResult(
                JSON.stringify({ status: "connected", connected: true }),
              );
            }
            if (command === "argent" && args[1] === "debugger-evaluate") {
              const expression = args[args.indexOf("--expression") + 1];
              if (expression.includes("hasStoryIndex")) {
                return commandResult(
                  JSON.stringify({
                    result: {
                      hasChannel: true,
                      hasStoryIndex: true,
                      storyIds: [storyId],
                    },
                  }),
                );
              }
              if (expression.includes("setCurrentStory")) {
                return commandResult(JSON.stringify({ result: "selected" }));
              }
              return commandResult(JSON.stringify({ result: storyId }));
            }
            if (command === "argent" && args[1] === "screenshot") {
              const outputPath = args[args.indexOf("--out") + 1];
              await fs.writeFile(outputPath, pngBuffer(390, 844));
              return commandResult(JSON.stringify({ path: outputPath }));
            }
            if (
              command === "argent" &&
              ["await-screen-idle", "describe"].includes(args[1])
            ) {
              return commandResult("not-json");
            }
            throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
          },
          probeMetro: async () => ({
            ok: true,
            status: 200,
            body: "packager-status:running",
          }),
        },
      );

      expect(summary.status).toBe("passed");
      expect(summary.captured).toBe(1);
      expect(summary.artifacts[0]).toMatchObject({
        id: storyId,
        status: "captured",
        png: { width: 390, height: 844 },
        treePath: null,
        warnings: [
          expect.stringContaining(
            "screen-idle returned an unreadable response",
          ),
          expect.stringContaining("describe returned an unreadable response"),
        ],
      });
    } finally {
      await fs.rm(outputRoot, { recursive: true, force: true });
    }
  });

  it("waits through a delayed story selection before saving a screenshot", async () => {
    const outputRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "noquitlingo-mobile-storybook-test-"),
    );
    const storyId = "patterns-mobile-reading--loading";
    let selectionReads = 0;
    try {
      const summary = await captureMobileStorybook(
        parseArgs([
          "--output",
          outputRoot,
          "--wait-ms",
          "0",
          "--selection-timeout-ms",
          "1000",
        ]),
        {
          runCommand: async (command, args) => {
            if (command === "argent" && args[0] === "--version") {
              return commandResult("0.20.0\n");
            }
            if (command === "argent" && args[1] === "list-devices") {
              return commandResult(
                JSON.stringify({
                  devices: [
                    {
                      platform: "ios",
                      udid: "test-ios-simulator",
                      state: "booted",
                    },
                  ],
                  avds: [],
                }),
              );
            }
            if (command === "argent" && args[1] === "debugger-status") {
              return commandResult(
                JSON.stringify({ status: "connected", connected: true }),
              );
            }
            if (command === "argent" && args[1] === "debugger-evaluate") {
              const expression = args[args.indexOf("--expression") + 1];
              if (expression.includes("hasStoryIndex")) {
                return commandResult(
                  JSON.stringify({
                    result: {
                      hasChannel: true,
                      hasStoryIndex: true,
                      storyIds: [storyId],
                    },
                  }),
                );
              }
              if (expression.includes("setCurrentStory")) {
                return commandResult(JSON.stringify({ result: "selected" }));
              }
              selectionReads += 1;
              return commandResult(
                JSON.stringify({
                  result: selectionReads === 1 ? "stale-story" : storyId,
                }),
              );
            }
            if (command === "argent" && args[1] === "screenshot") {
              const outputPath = args[args.indexOf("--out") + 1];
              await fs.writeFile(outputPath, pngBuffer(390, 844));
              return commandResult(JSON.stringify({ path: outputPath }));
            }
            throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
          },
          probeMetro: async () => ({
            ok: true,
            status: 200,
            body: "packager-status:running",
          }),
        },
      );

      expect(summary.status).toBe("passed");
      expect(summary.captured).toBe(1);
      expect(selectionReads).toBe(3);
    } finally {
      await fs.rm(outputRoot, { recursive: true, force: true });
    }
  });

  it("stops after a runtime disconnect and records skipped stories", async () => {
    const outputRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "noquitlingo-mobile-storybook-test-"),
    );
    const storyIds = ["story-a", "story-b", "story-c"];
    let activeStory = null;
    let screenshotCalls = 0;
    try {
      const summary = await captureMobileStorybook(
        parseArgs([
          "--output",
          outputRoot,
          "--wait-ms",
          "0",
          "--selection-timeout-ms",
          "500",
        ]),
        {
          runCommand: async (command, args) => {
            if (command === "argent" && args[0] === "--version") {
              return commandResult("test-version\n");
            }
            if (command === "argent" && args[1] === "list-devices") {
              return commandResult(
                JSON.stringify({
                  devices: [
                    {
                      platform: "ios",
                      udid: "test-ios-simulator",
                      state: "booted",
                    },
                  ],
                  avds: [],
                }),
              );
            }
            if (command === "argent" && args[1] === "debugger-status") {
              return commandResult(
                JSON.stringify({ status: "connected", connected: true }),
              );
            }
            if (command === "argent" && args[1] === "debugger-evaluate") {
              const expression = args[args.indexOf("--expression") + 1];
              if (expression.includes("hasStoryIndex")) {
                return commandResult(
                  JSON.stringify({
                    result: {
                      hasChannel: true,
                      hasStoryIndex: true,
                      storyIds,
                      storyEntries: storyIds.map((id) => ({
                        id,
                        title: "Test/Stories",
                        name: id,
                        type: "story",
                      })),
                    },
                  }),
                );
              }
              if (expression.includes("setCurrentStory")) {
                if (expression.includes('"story-b"')) {
                  return commandResult("", {
                    ok: false,
                    stderr: "[Tool:debugger-evaluate] CDP connection closed",
                  });
                }
                activeStory = expression.includes('"story-a"')
                  ? "story-a"
                  : "story-c";
                return commandResult(JSON.stringify({ result: "selected" }));
              }
              return commandResult(JSON.stringify({ result: activeStory }));
            }
            if (command === "argent" && args[1] === "screenshot") {
              screenshotCalls += 1;
              const outputPath = args[args.indexOf("--out") + 1];
              await fs.writeFile(outputPath, pngBuffer(390, 844));
              return commandResult(JSON.stringify({ path: outputPath }));
            }
            throw new Error(`Unexpected command: ${command} ${args.join(" ")}`);
          },
          probeMetro: async () => ({
            ok: true,
            status: 200,
            body: "packager-status:running",
          }),
        },
      );

      expect(summary.status).toBe("blocked");
      expect(summary.captured).toBe(1);
      expect(summary.failed).toBe(1);
      expect(summary.skipped).toBe(1);
      expect(summary.artifacts).toHaveLength(3);
      expect(summary.artifacts[2]).toMatchObject({
        id: "story-c",
        status: "skipped",
        skipReason: "infrastructure-failure",
      });
      expect(summary.retryStoryIds).toEqual(["story-b", "story-c"]);
      expect(summary.infrastructureFailure).toMatchObject({
        storyId: "story-b",
      });
      expect(screenshotCalls).toBe(1);
    } finally {
      await fs.rm(outputRoot, { recursive: true, force: true });
    }
  });

  it("refuses a non-empty output directory", async () => {
    const outputRoot = await fs.mkdtemp(
      path.join(os.tmpdir(), "noquitlingo-mobile-storybook-test-"),
    );
    try {
      await fs.writeFile(path.join(outputRoot, "stale.png"), "stale");
      await expect(prepareOutputDirectory(outputRoot)).rejects.toThrow(
        /not empty/,
      );
    } finally {
      await fs.rm(outputRoot, { recursive: true, force: true });
    }
  });
});
