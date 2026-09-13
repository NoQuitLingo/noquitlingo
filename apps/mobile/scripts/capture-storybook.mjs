import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import spawn from "cross-spawn";

import {
  filterStoryEntries,
  formatStoryEntries,
  formatStoryGroups,
  listStoryGroups,
  sanitizeStoryId,
} from "../../../scripts/storybook-groups.mjs";
import {
  parseAdbDevices,
  selectAdbFallbackDevice,
} from "./android-device-discovery.mjs";

export { parseAdbDevices, selectAdbFallbackDevice };

const DEFAULT_OPTIONS = {
  device: null,
  port: 8081,
  output: null,
  storyPrefix: null,
  storyIds: [],
  limit: null,
  waitMs: 1000,
  selectionTimeoutMs: 15000,
  groups: [],
  listGroups: false,
  listStories: false,
  jsonOutput: false,
  scale: 1,
  trees: false,
  screenIdle: false,
  screenIdleTimeoutMs: 3000,
  preflightOnly: false,
};

export const STORYBOOK_RUNTIME_EXPRESSION = `(() => {
  const entries = globalThis.view?._storyIndex?.entries;
  const hasChannel = typeof globalThis.view?._channel?.emit === "function";
  const hasStoryIndex = Boolean(entries && typeof entries === "object");
  const pairs =
    hasStoryIndex && typeof entries.entries === "function"
      ? Array.from(entries.entries())
      : hasStoryIndex
        ? Object.entries(entries)
        : [];
  const storyEntries = pairs
    .map(([id, entry]) => ({
      id,
      title:
        typeof entry?.title === "string"
          ? entry.title
          : typeof entry?.kind === "string"
            ? entry.kind
            : null,
      group:
        typeof entry?.group === "string"
          ? entry.group
          : typeof entry?.title === "string"
            ? entry.title
            : typeof entry?.kind === "string"
              ? entry.kind
              : null,
      name: typeof entry?.name === "string" ? entry.name : null,
      type: entry?.type === "docs" ? "docs" : "story",
    }))
    .filter((entry) => typeof entry.id === "string");
  const storyIds = storyEntries.map((entry) => entry.id);

  return {
    hasChannel,
    hasStoryIndex,
    currentStoryId: globalThis.view?._preview?.currentSelection?.storyId ?? null,
    storyIds,
    storyEntries,
  };
})()`
  .replace(/\r?\n\s*/g, " ")
  .trim();
const CURRENT_STORY_EXPRESSION =
  "globalThis.view?._preview?.currentSelection?.storyId ?? null";

function readOption(argv, index, name) {
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} requires a value`);
  }
  return value;
}

function readNumberOption(
  argv,
  index,
  name,
  { positive = false, maximum = null } = {},
) {
  const raw = readOption(argv, index, name);
  const value = Number(raw);
  const invalid =
    !Number.isFinite(value) ||
    (positive ? value <= 0 : value < 0) ||
    (maximum !== null && value > maximum);
  if (invalid) {
    const range = maximum === null ? "" : ` and at most ${maximum}`;
    throw new Error(
      `${name} must be a ${positive ? "positive" : "non-negative"} number${range}`,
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
      case "--device":
        options.device = readOption(argv, index, arg);
        index += 1;
        break;
      case "--port":
        options.port = readNumberOption(argv, index, arg, { positive: true });
        index += 1;
        break;
      case "--output":
      case "--out":
        options.output = readOption(argv, index, arg);
        index += 1;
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
      case "--selection-timeout-ms":
        options.selectionTimeoutMs = readNumberOption(argv, index, arg, {
          positive: true,
        });
        index += 1;
        break;
      case "--scale":
        options.scale = readNumberOption(argv, index, arg, {
          positive: true,
          maximum: 1,
        });
        index += 1;
        break;
      case "--trees":
        options.trees = true;
        break;
      case "--screen-idle":
        options.screenIdle = true;
        break;
      case "--screen-idle-timeout-ms":
        options.screenIdleTimeoutMs = readNumberOption(argv, index, arg, {
          positive: true,
        });
        index += 1;
        break;
      case "--preflight-only":
        options.preflightOnly = true;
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

export function parseArgentJson(stdout, label = "Argent") {
  const raw = String(stdout ?? "")
    .replace(/^\uFEFF/, "")
    .replace(/\x1b\[[0-?]*[ -/]*[@-~]/g, "")
    .trim();
  const candidates = [raw];
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  candidates.push(...lines.reverse());

  for (const opener of ["{", "["]) {
    const start = raw.indexOf(opener);
    const closer = opener === "{" ? "}" : "]";
    const end = raw.lastIndexOf(closer);
    if (start >= 0 && end > start) {
      candidates.push(raw.slice(start, end + 1));
    }
  }

  for (const candidate of candidates) {
    try {
      return JSON.parse(candidate);
    } catch {
      // Argent may prefix a structured response with diagnostic lines.
    }
  }

  try {
    JSON.parse(raw);
  } catch (error) {
    throw new Error(`${label} did not return valid JSON: ${error.message}`);
  }
  throw new Error(`${label} did not return valid JSON`);
}

function parseArgentPayload(stdout, label) {
  return extractEvaluationResult(parseArgentJson(stdout, label));
}

export function getDeviceId(device) {
  return device?.serial ?? device?.udid ?? device?.id ?? null;
}

function isReadyDevice(device) {
  if (String(device?.runtimeKind ?? "").toLowerCase() === "tv") return false;
  if (device?.ready === false || device?.available === false) return false;
  if (!device?.state) return true;
  return [
    "active",
    "available",
    "booted",
    "connected",
    "device",
    "launched",
    "online",
    "ready",
    "running",
  ].includes(String(device.state).toLowerCase());
}

export function selectArgentDevice(payload, requestedId = null) {
  const normalizedPayload = extractEvaluationResult(payload);
  const devices = Array.isArray(normalizedPayload?.devices)
    ? normalizedPayload.devices
    : [];
  const supported = devices.filter(
    (device) =>
      ["android", "ios"].includes(String(device.platform).toLowerCase()) &&
      String(device.runtimeKind ?? "").toLowerCase() !== "tv" &&
      getDeviceId(device),
  );

  if (requestedId) {
    return (
      supported.find(
        (device) =>
          getDeviceId(device) === requestedId && isReadyDevice(device),
      ) ?? null
    );
  }
  return supported.find(isReadyDevice) ?? null;
}

export function hasAdbReverse(stdout, port) {
  const endpoint = `tcp:${port}`;
  return String(stdout)
    .split(/\r?\n/)
    .some(
      (line) =>
        line
          .split(/\s+/)
          .filter(Boolean)
          .filter((value) => value === endpoint).length >= 2,
    );
}

export function parseAndroidScreenState(stdout) {
  const value = String(stdout ?? "");
  const keyguardMatch =
    /(?:^|\n)\s*(?:showing|mIsShowing)=(true|false)\b/i.exec(value);
  const screenMatch = /screenState=SCREEN_STATE_(ON|OFF)\b/i.exec(value);
  const interactiveMatch =
    /interactiveState=INTERACTIVE_STATE_(AWAKE|SLEEP)\b/i.exec(value);

  return {
    detected: Boolean(keyguardMatch || screenMatch || interactiveMatch),
    locked: keyguardMatch ? keyguardMatch[1].toLowerCase() === "true" : null,
    interactive: screenMatch
      ? screenMatch[1].toUpperCase() === "ON"
      : interactiveMatch
        ? interactiveMatch[1].toUpperCase() === "AWAKE"
        : null,
  };
}

export function extractEvaluationResult(payload) {
  let current = payload;
  for (let depth = 0; depth < 4; depth += 1) {
    if (current && Object.hasOwn(current, "result")) {
      current = current.result;
      continue;
    }
    if (current && Object.hasOwn(current, "value")) {
      current = current.value;
      continue;
    }
    if (typeof current === "string" && /^[\[{]/.test(current.trim())) {
      try {
        current = JSON.parse(current);
        continue;
      } catch {
        // Keep the original string when it is not serialized JSON.
      }
    }
    break;
  }
  return current;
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

export function runCommand(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      windowsHide: true,
      env: options.env ?? process.env,
    });
    let stdout = "";
    let stderr = "";
    let settled = false;
    const timeoutMs = options.timeoutMs ?? 60000;
    const timer = setTimeout(() => {
      if (settled) return;
      child.kill();
      settled = true;
      resolve({
        ok: false,
        exitCode: null,
        stdout,
        stderr,
        errorCode: "TIMEOUT",
      });
    }, timeoutMs);

    child.stdout?.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr?.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: false,
        exitCode: null,
        stdout,
        stderr,
        errorCode: error.code ?? "SPAWN_ERROR",
      });
    });
    child.on("close", (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        ok: exitCode === 0,
        exitCode,
        stdout,
        stderr,
        errorCode: null,
      });
    });
  });
}

async function probeMetro(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/status`, {
      signal: AbortSignal.timeout(3000),
    });
    const body = await response.text();
    return { ok: response.ok, status: response.status, body };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function createDependencies() {
  return { runCommand, probeMetro };
}

async function runArgent(dependencies, tool, args = [], options = {}) {
  return dependencies.runCommand(
    "argent",
    ["run", tool, ...args, "--json"],
    options,
  );
}

function commandFailure(result) {
  return (
    String(result?.stderr ?? "").trim() ||
    String(result?.stdout ?? "").trim() ||
    result?.errorCode ||
    "command failed"
  );
}

export function isInfrastructureFailure(value) {
  const message = value instanceof Error ? value.message : String(value ?? "");
  return /\b(?:TIMEOUT|EMFILE)\b|too many open files|CDP connection closed|no CDP targets|WebSocket.*(?:closed|not open)|Metro at port .*not running|JsRuntimeDebugger|runtime is not connected|device.*(?:offline|unauthorized|not reachable|disconnected)|adb.*(?:daemon|cannot connect|unauthorized|offline|transport)|transport.*(?:closed|error|offline)|(?:ECONNREFUSED|ECONNRESET|EPIPE|connection refused)/i.test(
    message,
  );
}

function addCheck(checks, name, status, detail, guidance = null) {
  checks.push({ name, status, detail, guidance });
}

export async function preflightMobileStorybook(
  options,
  dependencies = createDependencies(),
) {
  options = { ...DEFAULT_OPTIONS, ...(options ?? {}) };
  const checks = [];
  const result = {
    ok: false,
    checks,
    device: null,
    deviceId: null,
    storyEntries: [],
    storyIds: [],
  };

  const versionCommand = await dependencies.runCommand("argent", ["--version"]);
  if (!versionCommand.ok && versionCommand.errorCode === "ENOENT") {
    addCheck(
      checks,
      "argent",
      "fail",
      `Argent is unavailable (${commandFailure(versionCommand)})`,
      "Install a current Argent CLI release and ensure argent is on PATH.",
    );
    return result;
  }

  if (versionCommand.ok) {
    const version =
      String(versionCommand.stdout ?? "").trim() ||
      String(versionCommand.stderr ?? "").trim() ||
      "unknown";
    addCheck(
      checks,
      "argent",
      "pass",
      `Detected Argent ${version}; compatibility will be determined by capability checks`,
    );
  } else {
    addCheck(
      checks,
      "argent",
      "warn",
      `Argent version probe was unavailable (${commandFailure(versionCommand)}); continuing with capability checks`,
      "The installed CLI does not need to expose a version flag as long as the required argent run tools work.",
    );
  }

  const listCommand = await runArgent(dependencies, "list-devices", [], {
    timeoutMs: 30_000,
  });
  if (!listCommand.ok) {
    addCheck(
      checks,
      "device-discovery",
      "fail",
      commandFailure(listCommand),
      "Run argent run list-devices --json and resolve the reported tool-server or SDK error.",
    );
    return result;
  }

  let devicePayload;
  try {
    devicePayload = parseArgentPayload(
      listCommand.stdout,
      "argent list-devices",
    );
  } catch (error) {
    addCheck(
      checks,
      "device-discovery",
      "fail",
      error.message,
      "Re-run with --json.",
    );
    return result;
  }

  let device = selectArgentDevice(devicePayload, options.device);
  let discoverySource = "argent";

  // A dropped wireless transport can make Argent's bounded `adb devices`
  // subprocess time out once. Argent currently degrades that error to an empty
  // Android list, which is indistinguishable from having no device. Cross-check
  // ADB before accepting the empty result, then give Argent one bounded retry so
  // its own richer metadata remains authoritative when the transport recovered.
  if (!device) {
    const adbDiscovery = await dependencies.runCommand("adb", ["devices"], {
      timeoutMs: 10_000,
    });
    const adbCandidate = adbDiscovery.ok
      ? selectAdbFallbackDevice(adbDiscovery.stdout, options.device)
      : null;
    const existingCandidate = (
      Array.isArray(devicePayload?.devices) ? devicePayload.devices : []
    ).find((candidate) => getDeviceId(candidate) === adbCandidate?.serial);
    const adbFallback =
      String(existingCandidate?.runtimeKind ?? "").toLowerCase() === "tv"
        ? null
        : adbCandidate;

    if (adbFallback) {
      const retryCommand = await runArgent(dependencies, "list-devices", [], {
        timeoutMs: 30_000,
      });
      if (retryCommand.ok) {
        try {
          const retryPayload = parseArgentPayload(
            retryCommand.stdout,
            "argent list-devices retry",
          );
          devicePayload = retryPayload;
          device = selectArgentDevice(retryPayload, options.device);
          if (device) discoverySource = "argent-retry";
        } catch {
          // ADB already proved this Android serial is ready. The compatibility
          // record below is enough for subsequent Argent tools, which address
          // Android targets by serial.
        }
      }

      if (!device) {
        device = adbFallback;
        discoverySource = "adb-fallback";
      }
    }
  }

  if (!device) {
    const avdNames = (
      Array.isArray(devicePayload?.avds) ? devicePayload.avds : []
    )
      .map((avd) => avd.name)
      .filter(Boolean);
    const requested = options.device ? ` matching ${options.device}` : "";
    const guidance = avdNames.length
      ? `Start an available AVD: argent run boot-device --avdName "${avdNames[0]}"`
      : "Start or connect an Android/iOS device, then run argent run list-devices --json.";
    addCheck(
      checks,
      "device-discovery",
      "fail",
      `No ready phone/tablet device${requested} was discovered`,
      guidance,
    );
    return result;
  }

  const deviceId = getDeviceId(device);
  result.device = device;
  result.deviceId = deviceId;
  addCheck(
    checks,
    "device-discovery",
    discoverySource === "adb-fallback" ? "warn" : "pass",
    discoverySource === "adb-fallback"
      ? `Selected Android device ${deviceId} through the ADB fallback after Argent did not report it on two attempts`
      : discoverySource === "argent-retry"
        ? `Selected ${String(device.platform).toLowerCase()} device ${deviceId} after retrying Argent discovery`
        : `Selected ${String(device.platform).toLowerCase()} device ${deviceId}`,
    discoverySource === "adb-fallback"
      ? "Argent discovery is stale, but ADB reports the serial as ready; reconnect the wireless transport if later Argent commands fail."
      : null,
  );

  if (String(device.platform).toLowerCase() === "android") {
    const adbVersion = await dependencies.runCommand("adb", ["version"], {
      timeoutMs: 10_000,
    });
    if (!adbVersion.ok) {
      addCheck(
        checks,
        "adb",
        "fail",
        `ADB is unavailable (${commandFailure(adbVersion)})`,
        "Install Android SDK Platform Tools and add adb to PATH.",
      );
      return result;
    }

    const adbDevices = await dependencies.runCommand("adb", ["devices"], {
      timeoutMs: 10_000,
    });
    const selectedAdbDevice = parseAdbDevices(adbDevices.stdout).find(
      (entry) => entry.serial === deviceId,
    );
    if (!adbDevices.ok) {
      addCheck(
        checks,
        "adb",
        "fail",
        `adb devices failed: ${commandFailure(adbDevices)}`,
        "Start the ADB server, reconnect the device, and run adb devices again.",
      );
      return result;
    }
    if (selectedAdbDevice?.state !== "device") {
      const state = selectedAdbDevice?.state ?? "not listed";
      addCheck(
        checks,
        "adb",
        "fail",
        `Android device ${deviceId} is in adb state "${state}", not "device"`,
        state === "unauthorized"
          ? "Unlock the device and accept the USB debugging authorization prompt."
          : "Unlock the device, authorize USB debugging, reconnect it, or finish booting the emulator.",
      );
      return result;
    }
    addCheck(checks, "adb", "pass", `ADB can access ${deviceId}`);

    const windowPolicy = await dependencies.runCommand(
      "adb",
      ["-s", deviceId, "shell", "dumpsys", "window", "policy"],
      { timeoutMs: 10_000 },
    );
    if (!windowPolicy.ok) {
      addCheck(
        checks,
        "screen-state",
        "warn",
        `Unable to inspect Android lock state: ${commandFailure(windowPolicy)}`,
        "Manually wake and unlock the device before capture.",
      );
    } else {
      const screenState = parseAndroidScreenState(windowPolicy.stdout);
      if (
        !screenState.detected ||
        screenState.locked === null ||
        screenState.interactive === null
      ) {
        addCheck(
          checks,
          "screen-state",
          "warn",
          "Android did not expose a recognizable keyguard/screen state",
          "Manually wake and unlock the device before capture.",
        );
      } else if (screenState.locked || !screenState.interactive) {
        addCheck(
          checks,
          "screen-state",
          "fail",
          `Android device ${deviceId} is ${screenState.locked ? "locked" : "not interactive"}`,
          "Wake and unlock the device, keep it on the Storybook-enabled app, then rerun preflight.",
        );
        return result;
      } else {
        addCheck(
          checks,
          "screen-state",
          "pass",
          "Android device is awake and unlocked",
        );
      }
    }

    const reverse = await dependencies.runCommand(
      "adb",
      ["-s", deviceId, "reverse", "--list"],
      { timeoutMs: 10_000 },
    );
    if (!reverse.ok || !hasAdbReverse(reverse.stdout, options.port)) {
      addCheck(
        checks,
        "adb-reverse",
        "warn",
        reverse.ok
          ? `tcp:${options.port} is not reversed for ${deviceId}`
          : `Unable to inspect ADB reverse mappings: ${commandFailure(reverse)}`,
        `Run: adb -s ${deviceId} reverse tcp:${options.port} tcp:${options.port}`,
      );
    } else {
      addCheck(
        checks,
        "adb-reverse",
        "pass",
        `tcp:${options.port} reverse is configured`,
      );
    }
  } else {
    addCheck(checks, "adb", "skip", "ADB is not required for an iOS simulator");
    addCheck(
      checks,
      "screen-state",
      "manual",
      "The iOS simulator lock/visibility state is not exposed reliably by this cross-platform preflight",
      "Confirm the simulator is awake, unlocked, and showing the Storybook-enabled app.",
    );
  }

  const metro = await dependencies.probeMetro(options.port);
  if (!metro.ok) {
    addCheck(
      checks,
      "metro",
      "fail",
      metro.error ?? `Metro returned HTTP ${metro.status}`,
      "Start Storybook Metro with: pnpm storybook:mobile",
    );
    return result;
  }
  addCheck(
    checks,
    "metro",
    "pass",
    `Metro is reachable on 127.0.0.1:${options.port}`,
  );

  const debuggerCommand = await runArgent(dependencies, "debugger-status", [
    "--device_id",
    deviceId,
    "--port",
    String(options.port),
  ]);
  if (!debuggerCommand.ok) {
    addCheck(
      checks,
      "runtime",
      "fail",
      commandFailure(debuggerCommand),
      "Open the Storybook-enabled dev client and confirm it is connected to Metro.",
    );
    return result;
  }

  let debuggerStatus;
  try {
    debuggerStatus = parseArgentPayload(
      debuggerCommand.stdout,
      "argent debugger-status",
    );
  } catch (error) {
    addCheck(
      checks,
      "runtime",
      "fail",
      error.message,
      "Run argent run debugger-status --json and inspect the raw CLI response.",
    );
    return result;
  }
  const runtimeConnected =
    debuggerStatus.connected === true ||
    String(debuggerStatus.status ?? "").toLowerCase() === "connected";
  if (!runtimeConnected) {
    addCheck(
      checks,
      "runtime",
      "fail",
      debuggerStatus.detail ??
        debuggerStatus.reason ??
        "No app runtime is connected",
      debuggerStatus.guidance ??
        "Open the Storybook-enabled dev client and confirm it is connected to Metro.",
    );
    return result;
  }
  addCheck(
    checks,
    "runtime",
    "pass",
    `Connected to ${debuggerStatus.appName ?? "app runtime"}`,
  );

  const storybookCommand = await runArgent(dependencies, "debugger-evaluate", [
    "--device_id",
    deviceId,
    "--port",
    String(options.port),
    "--expression",
    STORYBOOK_RUNTIME_EXPRESSION,
  ]);
  if (!storybookCommand.ok) {
    addCheck(
      checks,
      "storybook-runtime",
      "fail",
      commandFailure(storybookCommand),
      "Open Settings -> Design System in the Storybook-enabled dev client.",
    );
    return result;
  }

  let evaluation;
  try {
    evaluation = parseArgentPayload(
      storybookCommand.stdout,
      "argent debugger-evaluate",
    );
  } catch (error) {
    addCheck(
      checks,
      "storybook-runtime",
      "fail",
      error.message,
      "Run argent run debugger-evaluate --help and verify the installed Argent JSON contract.",
    );
    return result;
  }
  if (
    !evaluation?.hasChannel ||
    !evaluation?.hasStoryIndex ||
    !Array.isArray(evaluation.storyIds)
  ) {
    addCheck(
      checks,
      "storybook-runtime",
      "fail",
      "The connected app does not expose the Storybook channel and story index",
      "Start Metro with pnpm storybook:mobile, use a Storybook-enabled dev client, and open Settings -> Design System.",
    );
    return result;
  }

  const runtimeEntries = Array.isArray(evaluation.storyEntries)
    ? evaluation.storyEntries
    : evaluation.storyIds.map((id) => ({ id, type: "story" }));
  if (!runtimeEntries.some((entry) => entry.title || entry.group)) {
    addCheck(
      checks,
      "storybook-groups",
      "warn",
      "The live Storybook index has story IDs but no title metadata; group listing and --group filtering will be unavailable",
      "Use --story-prefix or update the Storybook runtime so index entries expose title metadata.",
    );
  }
  let storyEntries;
  try {
    storyEntries = filterStoryEntries(runtimeEntries, {
      storyPrefix: options.storyPrefix,
      storyIds: options.storyIds,
      groups: options.groups,
    });
  } catch (error) {
    addCheck(
      checks,
      "storybook-runtime",
      "fail",
      error instanceof Error ? error.message : String(error),
      "Use --list-stories to inspect registered IDs before selecting exact stories.",
    );
    return result;
  }
  result.storyEntries = options.limit
    ? storyEntries.slice(0, options.limit)
    : storyEntries;
  result.storyIds = result.storyEntries.map((entry) => entry.id);
  if (result.storyIds.length === 0) {
    addCheck(
      checks,
      "storybook-runtime",
      "fail",
      "No registered stories matched the requested filters",
      "Remove --story-prefix/--group/--limit or inspect the runtime story index.",
    );
    return result;
  }
  addCheck(
    checks,
    "storybook-runtime",
    "pass",
    `Discovered ${result.storyIds.length} matching stories`,
  );
  addCheck(
    checks,
    "fixture-state",
    "manual",
    "Story-specific animation phases, private data, and required interactions cannot be inferred automatically",
    "Use --story-prefix for a reviewed batch; review time-based stories separately and adjust --wait-ms when needed.",
  );

  result.ok = true;
  return result;
}

export async function discoverMobileStorybookGroups(
  options,
  dependencies = createDependencies(),
) {
  options = { ...DEFAULT_OPTIONS, ...(options ?? {}) };
  const preserveStoryFilters = options.listStories === true;
  const preflight = await preflightMobileStorybook(
    {
      ...options,
      groups: preserveStoryFilters ? options.groups : [],
      limit: preserveStoryFilters ? options.limit : null,
    },
    dependencies,
  );
  return {
    preflight,
    groups: listStoryGroups(preflight.storyEntries),
  };
}

function timestampSlug() {
  return new Date().toISOString().replace(/[.:]/g, "-");
}

function defaultOutputPath() {
  return path.join(
    os.tmpdir(),
    "lumoralingo-storybook",
    `mobile-${timestampSlug()}`,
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

function artifactName(index, total, storyId, extension) {
  const digits = Math.max(3, String(total).length);
  return `${String(index + 1).padStart(digits, "0")}-${sanitizeStoryId(storyId)}.${extension}`;
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function waitForStorySelection(
  dependencies,
  { deviceId, port, storyId, initialWaitMs, timeoutMs },
) {
  const effectiveInitialWaitMs = initialWaitMs ?? DEFAULT_OPTIONS.waitMs;
  const effectiveTimeoutMs = timeoutMs ?? DEFAULT_OPTIONS.selectionTimeoutMs;
  if (effectiveInitialWaitMs > 0) await delay(effectiveInitialWaitMs);

  const deadline = Date.now() + effectiveTimeoutMs;
  let currentStoryId = null;
  let consecutiveMatches = 0;
  while (Date.now() <= deadline) {
    const currentStory = await runArgent(dependencies, "debugger-evaluate", [
      "--device_id",
      deviceId,
      "--port",
      String(port),
      "--expression",
      CURRENT_STORY_EXPRESSION,
    ]);
    if (!currentStory.ok) {
      throw new Error(
        `Story selection verification failed: ${commandFailure(currentStory)}`,
      );
    }

    currentStoryId = parseArgentPayload(
      currentStory.stdout,
      "argent story selection verification",
    );
    if (currentStoryId === storyId) {
      consecutiveMatches += 1;
      if (consecutiveMatches >= 2) return currentStoryId;
    } else {
      consecutiveMatches = 0;
    }

    const remainingMs = deadline - Date.now();
    if (remainingMs <= 0) break;
    await delay(Math.min(100, remainingMs));
  }

  throw new Error(
    `Story selection did not settle within ${effectiveTimeoutMs}ms: expected ${storyId}, received ${currentStoryId ?? "no active story"}`,
  );
}

function printPreflight(checks) {
  for (const check of checks) {
    const label = check.status.toUpperCase().padEnd(6);
    console.log(`${label} ${check.name}: ${check.detail}`);
    if (check.guidance && check.status !== "pass") {
      console.log(`       ${check.guidance}`);
    }
  }
}

export async function captureMobileStorybook(
  options,
  dependencies = createDependencies(),
) {
  options = { ...DEFAULT_OPTIONS, ...(options ?? {}) };
  const outputRoot = path.resolve(options.output ?? defaultOutputPath());
  const screenshotRoot = path.join(outputRoot, "screenshots");
  const treeRoot = path.join(outputRoot, "trees");
  const summaryPath = path.join(outputRoot, "summary.json");
  await prepareOutputDirectory(outputRoot);
  await fs.mkdir(screenshotRoot, { recursive: true });
  if (options.trees) await fs.mkdir(treeRoot, { recursive: true });

  const startedAt = new Date();
  const summary = {
    target: "mobile-storybook",
    startedAt: startedAt.toISOString(),
    finishedAt: null,
    status: "preflight",
    outputRoot,
    summaryPath,
    options: {
      device: options.device,
      port: options.port,
      storyPrefix: options.storyPrefix,
      storyIds: options.storyIds,
      groups: options.groups,
      listGroups: options.listGroups,
      listStories: options.listStories,
      jsonOutput: options.jsonOutput,
      limit: options.limit,
      waitMs: options.waitMs,
      selectionTimeoutMs: options.selectionTimeoutMs,
      scale: options.scale,
      trees: options.trees,
      screenIdle: options.screenIdle,
      screenIdleTimeoutMs: options.screenIdleTimeoutMs,
      preflightOnly: options.preflightOnly,
    },
    preflight: {
      ok: false,
      checks: [],
      device: null,
      deviceId: null,
      storyEntries: [],
      storyIds: [],
    },
    expected: 0,
    captured: 0,
    failed: 0,
    skipped: 0,
    retryStoryIds: [],
    infrastructureFailure: null,
    artifacts: [],
  };

  try {
    const preflight = await preflightMobileStorybook(options, dependencies);
    summary.preflight = preflight;
    summary.expected = preflight.storyIds.length;
    summary.status = preflight.ok ? "ready" : "blocked";
    printPreflight(preflight.checks);

    if (!preflight.ok || options.preflightOnly) {
      return summary;
    }

    summary.status = "running";
    for (let index = 0; index < preflight.storyIds.length; index += 1) {
      const storyId = preflight.storyIds[index];
      const storyEntry = preflight.storyEntries[index] ?? { id: storyId };
      const screenshotPath = path.join(
        screenshotRoot,
        artifactName(index, preflight.storyIds.length, storyId, "png"),
      );
      const artifact = {
        id: storyId,
        title: storyEntry.title ?? null,
        name: storyEntry.name ?? null,
        type: storyEntry.type ?? "story",
        outputPath: screenshotPath,
        treePath: null,
        status: "running",
        warnings: [],
      };
      summary.artifacts.push(artifact);

      try {
        const expression = `globalThis.view._channel.emit("setCurrentStory", { storyId: ${JSON.stringify(storyId)}, viewMode: "story" }); "selected"`;
        const selection = await runArgent(dependencies, "debugger-evaluate", [
          "--device_id",
          preflight.deviceId,
          "--port",
          String(options.port),
          "--expression",
          expression,
        ]);
        if (!selection.ok) {
          throw new Error(
            `Story selection failed: ${commandFailure(selection)}`,
          );
        }

        await waitForStorySelection(dependencies, {
          deviceId: preflight.deviceId,
          port: options.port,
          storyId,
          initialWaitMs: options.waitMs,
          timeoutMs: options.selectionTimeoutMs,
        });

        if (options.screenIdle) {
          const idle = await runArgent(dependencies, "await-screen-idle", [
            "--udid",
            preflight.deviceId,
            "--timeoutMs",
            String(options.screenIdleTimeoutMs),
          ]);
          if (!idle.ok) {
            if (isInfrastructureFailure(commandFailure(idle))) {
              throw new Error(
                `Screen-idle infrastructure check failed: ${commandFailure(idle)}`,
              );
            }
            artifact.warnings.push(
              `screen-idle failed: ${commandFailure(idle)}`,
            );
          } else {
            try {
              const idleResult = parseArgentPayload(
                idle.stdout,
                "argent await-screen-idle",
              );
              if (idleResult.settled === false) {
                artifact.warnings.push(
                  `screen remained active for ${idleResult.waitedMs ?? options.screenIdleTimeoutMs}ms`,
                );
              }
            } catch (error) {
              artifact.warnings.push(
                `screen-idle returned an unreadable response: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        }

        if (options.trees) {
          const tree = await runArgent(dependencies, "describe", [
            "--udid",
            preflight.deviceId,
          ]);
          if (!tree.ok) {
            if (isInfrastructureFailure(commandFailure(tree))) {
              throw new Error(
                `Accessibility-tree infrastructure check failed: ${commandFailure(tree)}`,
              );
            }
            artifact.warnings.push(`describe failed: ${commandFailure(tree)}`);
          } else {
            try {
              const treePayload = parseArgentPayload(
                tree.stdout,
                "argent describe",
              );
              artifact.treePath = path.join(
                treeRoot,
                artifactName(index, preflight.storyIds.length, storyId, "json"),
              );
              await fs.writeFile(
                artifact.treePath,
                `${JSON.stringify(treePayload, null, 2)}\n`,
                "utf8",
              );
            } catch (error) {
              artifact.warnings.push(
                `describe returned an unreadable response: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        }

        const screenshot = await dependencies.runCommand(
          "argent",
          [
            "run",
            "screenshot",
            "--udid",
            preflight.deviceId,
            "--scale",
            String(options.scale),
            "--includeImageInContext",
            "false",
            "--out",
            screenshotPath,
          ],
          { timeoutMs: 120000 },
        );
        if (!screenshot.ok) {
          throw new Error(`Screenshot failed: ${commandFailure(screenshot)}`);
        }
        artifact.png = readPngMetadata(await fs.readFile(screenshotPath));
        artifact.status = "captured";
        summary.captured += 1;
        console.log(
          `[${index + 1}/${preflight.storyIds.length}] captured ${storyId} (${artifact.png.width}x${artifact.png.height})`,
        );
      } catch (error) {
        artifact.status = "failed";
        artifact.error = error instanceof Error ? error.message : String(error);
        summary.failed += 1;
        console.error(
          `[${index + 1}/${preflight.storyIds.length}] failed ${storyId}: ${artifact.error}`,
        );
        if (isInfrastructureFailure(artifact.error)) {
          summary.error = artifact.error;
          summary.infrastructureFailure = {
            storyId,
            detail: artifact.error,
          };
          const skippedEntries = preflight.storyEntries.slice(index + 1);
          summary.skipped = skippedEntries.length;
          for (let offset = 0; offset < skippedEntries.length; offset += 1) {
            const skippedEntry = skippedEntries[offset];
            const skippedIndex = index + offset + 1;
            summary.artifacts.push({
              id: skippedEntry.id,
              title: skippedEntry.title ?? null,
              name: skippedEntry.name ?? null,
              type: skippedEntry.type ?? "story",
              outputPath: path.join(
                screenshotRoot,
                artifactName(
                  skippedIndex,
                  preflight.storyIds.length,
                  skippedEntry.id,
                  "png",
                ),
              ),
              treePath: null,
              status: "skipped",
              skipReason: "infrastructure-failure",
              warnings: [],
            });
          }
          summary.guidance =
            "The device/runtime connection was lost. Restart the Storybook-enabled app or Metro, run storybook:mobile:preflight again, then rerun the affected group, story prefix, or the retryStoryIds recorded in this summary. The runner stopped to avoid repeating infrastructure failures.";
          break;
        }
      }
    }
    summary.status = summary.infrastructureFailure
      ? "blocked"
      : summary.failed === 0
        ? "passed"
        : "partial";
  } catch (error) {
    summary.status = "failed";
    summary.error = error instanceof Error ? error.message : String(error);
  } finally {
    summary.retryStoryIds = summary.artifacts
      .filter((artifact) => ["failed", "skipped"].includes(artifact.status))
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
  --device <id>                   Argent device ID (auto-selects a ready phone/tablet)
  --port <port>                   Metro port (default: 8081)
  --output <dir>                  Empty output directory (default: OS temp directory)
  --story-prefix <prefix>         Capture only matching runtime Story IDs
  --story-id <id>                 Capture one exact Story ID (repeatable)
  --group <title>                 Capture a Storybook title group (repeatable)
  --list-groups                   List available title groups without capturing
  --list-stories                  List the selected entries without capturing
  --json                          Emit JSON when used with a listing option
  --limit <count>                 Limit matching stories (useful for a probe)
  --wait-ms <ms>                  Initial wait after story selection (default: 1000)
  --selection-timeout-ms <ms>     Wait for the selected story to settle (default: 15000)
  --scale <0.01-1>                Screenshot scale (default: 1)
  --trees                         Save an accessibility tree for every story
  --screen-idle                   Try await-screen-idle before each screenshot
  --screen-idle-timeout-ms <ms>   Idle wait timeout (default: 3000)
  --preflight-only                Detect prerequisites without taking screenshots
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
    const listing = await discoverMobileStorybookGroups(options);
    if (!listing.preflight.ok) {
      printPreflight(listing.preflight.checks);
      throw new Error(
        "Mobile Storybook preflight blocked; resolve the checks above and retry.",
      );
    }
    if (options.listGroups) {
      process.stdout.write(
        formatStoryGroups(listing.groups, { json: options.jsonOutput }),
      );
    }
    if (options.listStories) {
      process.stdout.write(
        formatStoryEntries(listing.preflight.storyEntries, {
          json: options.jsonOutput,
        }),
      );
    }
    return;
  }

  const summary = await captureMobileStorybook(options);
  console.log(`Summary: ${summary.summaryPath}`);
  if (options.preflightOnly) {
    if (summary.status === "ready") {
      console.log(
        `Preflight passed; ${summary.expected} stories are ready to capture.`,
      );
    } else {
      console.error("Preflight blocked; resolve the checks above and retry.");
      process.exitCode = 1;
    }
    return;
  }
  console.log(
    `Captured ${summary.captured}/${summary.expected}; failed ${summary.failed}; skipped ${summary.skipped}`,
  );
  if (summary.guidance) console.error(summary.guidance);
  if (!["passed", "ready"].includes(summary.status)) {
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
