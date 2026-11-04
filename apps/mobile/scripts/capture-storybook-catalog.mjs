import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import spawn from "cross-spawn";

import {
  captureMobileStorybook,
  extractEvaluationResult,
  getDeviceId,
  parseAdbDevices,
  parseArgentJson,
  preflightMobileStorybook,
  runCommand,
  selectAdbFallbackDevice,
  selectArgentDevice,
  STORYBOOK_RUNTIME_EXPRESSION,
} from "./capture-storybook.mjs";
import {
  assertResumeCompatible,
  CATALOG_MANIFEST_NAME,
  createCatalogManifest,
  getPendingStoryIds,
  markInvalidArtifactsPending,
  mergeCaptureAttempt,
  nextAttemptNumber,
  validateCatalogTaxonomy,
  verifyCatalogArtifacts,
  writeCatalogReports,
  writeJsonAtomic,
} from "./storybook-catalog.mjs";

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const mobileRoot = path.resolve(scriptDir, "..");
const taxonomyPath = path.join(scriptDir, "storybook-catalog-taxonomy.json");
const appConfigPath = path.join(mobileRoot, "app.json");

const STORYBOOK_RUNTIME_NOT_ENABLED = "STORYBOOK_RUNTIME_NOT_ENABLED";

const DEFAULT_OPTIONS = {
  device: null,
  port: 8081,
  output: null,
  resume: false,
  storyPrefix: null,
  storyIds: [],
  groups: [],
  limit: null,
  waitMs: 1000,
  selectionTimeoutMs: 30000,
  runtimeTimeoutMs: 180000,
  metroTimeoutMs: 120000,
  maxRecoveries: 5,
  scale: 1,
  trees: false,
  screenIdle: false,
  screenIdleTimeoutMs: 3000,
};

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
  { positive = false, integer = false, maximum = null } = {},
) {
  const raw = readOption(argv, index, name);
  const value = Number(raw);
  const invalid =
    !Number.isFinite(value) ||
    (integer && !Number.isInteger(value)) ||
    (positive ? value <= 0 : value < 0) ||
    (maximum !== null && value > maximum);
  if (invalid) {
    throw new Error(`${name} has an invalid numeric value: ${raw}`);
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
        options.port = readNumberOption(argv, index, arg, {
          positive: true,
          integer: true,
        });
        index += 1;
        break;
      case "--output":
      case "--out":
        options.output = readOption(argv, index, arg);
        index += 1;
        break;
      case "--resume":
        options.resume = true;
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
      case "--limit":
        options.limit = readNumberOption(argv, index, arg, {
          positive: true,
          integer: true,
        });
        index += 1;
        break;
      case "--wait-ms":
        options.waitMs = readNumberOption(argv, index, arg);
        index += 1;
        break;
      case "--selection-timeout-ms":
        options.selectionTimeoutMs = readNumberOption(argv, index, arg, {
          positive: true,
          integer: true,
        });
        index += 1;
        break;
      case "--runtime-timeout-ms":
        options.runtimeTimeoutMs = readNumberOption(argv, index, arg, {
          positive: true,
          integer: true,
        });
        index += 1;
        break;
      case "--metro-timeout-ms":
        options.metroTimeoutMs = readNumberOption(argv, index, arg, {
          positive: true,
          integer: true,
        });
        index += 1;
        break;
      case "--max-recoveries":
        options.maxRecoveries = readNumberOption(argv, index, arg, {
          integer: true,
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
          integer: true,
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

function timestampSlug(now) {
  return now
    .toISOString()
    .replace(/[-:]/g, "")
    .replace(/\.\d{3}Z$/, "Z");
}

export function defaultCatalogOutputPath({
  now = new Date(),
  homeDirectory = os.homedir(),
  temporaryDirectory = os.tmpdir(),
  desktopExists = null,
} = {}) {
  const desktop = path.join(homeDirectory, "Desktop");
  const useDesktop =
    desktopExists === null
      ? true
      : typeof desktopExists === "function"
        ? desktopExists(desktop)
        : Boolean(desktopExists);
  const parent = useDesktop
    ? desktop
    : path.join(temporaryDirectory, "lumoralingo-storybook");
  return path.join(
    parent,
    `LumoraLingo-Mobile-Storybook-${timestampSlug(now)}`,
  );
}

export function buildDevClientUrl(slug, port) {
  const metroUrl = encodeURIComponent(`http://127.0.0.1:${port}`);
  return `exp+${slug}://expo-development-client/?url=${metroUrl}`;
}

export function buildDesignSystemUrl(scheme) {
  return `${scheme}://debug/design-system`;
}

export function parseReverseMappings(stdout) {
  return String(stdout ?? "")
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .map((line) => line.split(/\s+/))
    .filter((parts) => parts.length >= 2)
    .map((parts) => ({
      local: parts.at(-2),
      remote: parts.at(-1),
    }))
    .filter((mapping) => mapping.local && mapping.remote);
}

function commandFailure(result) {
  return (
    String(result?.stderr ?? "").trim() ||
    String(result?.stdout ?? "").trim() ||
    result?.errorCode ||
    "command failed"
  );
}

function serializeCommandResult(result) {
  return {
    ok: result?.ok === true,
    exitCode: result?.exitCode ?? null,
    errorCode: result?.errorCode ?? null,
    detail: result?.ok ? null : commandFailure(result).slice(0, 1000),
  };
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

async function probeMetro(port) {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/status`, {
      signal: AbortSignal.timeout(3000),
    });
    const body = await response.text();
    return {
      ok: response.ok && body.includes("packager-status:running"),
      status: response.status,
      body,
    };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

function createDependencies() {
  return {
    runCommand,
    probeMetro,
    delay,
    spawn,
  };
}

async function readJson(filePath) {
  return JSON.parse(await fs.readFile(filePath, "utf8"));
}

async function pathExists(filePath) {
  try {
    await fs.access(filePath);
    return true;
  } catch {
    return false;
  }
}

async function resolveOutputRoot(options) {
  if (options.output) return path.resolve(options.output);
  const desktop = path.join(os.homedir(), "Desktop");
  return path.resolve(
    defaultCatalogOutputPath({
      desktopExists: await pathExists(desktop),
    }),
  );
}

async function prepareCatalogDirectory(outputRoot, resume) {
  const manifestPath = path.join(outputRoot, CATALOG_MANIFEST_NAME);
  let entries = [];
  try {
    entries = await fs.readdir(outputRoot);
  } catch (error) {
    if (error?.code !== "ENOENT") throw error;
    await fs.mkdir(outputRoot, { recursive: true });
  }

  const hasManifest = await pathExists(manifestPath);
  if (entries.length > 0 && !hasManifest) {
    throw new Error(
      `Output directory is not empty and has no ${CATALOG_MANIFEST_NAME}: ${outputRoot}`,
    );
  }
  if (hasManifest && !resume) {
    throw new Error(
      `Output already contains a catalog. Pass --resume to continue it: ${outputRoot}`,
    );
  }
  if (resume && !hasManifest) {
    throw new Error(
      `--resume requires an existing ${CATALOG_MANIFEST_NAME}: ${outputRoot}`,
    );
  }

  await fs.mkdir(path.join(outputRoot, "_attempts"), { recursive: true });
  await fs.mkdir(path.join(outputRoot, "diagnostics"), { recursive: true });
  return {
    manifestPath,
    manifest: hasManifest ? await readJson(manifestPath) : null,
  };
}

export function latestMetroLogSequence(names) {
  const sequences = (names ?? [])
    .map((name) => /^metro-(\d+)\.log$/.exec(name))
    .filter(Boolean)
    .map((match) => Number(match[1]));
  return Math.max(0, ...sequences);
}

async function readLogTail(filePath, maximumBytes = 16000) {
  try {
    const handle = await fs.open(filePath, "r");
    try {
      const stat = await handle.stat();
      const length = Math.min(stat.size, maximumBytes);
      const buffer = Buffer.alloc(length);
      await handle.read(buffer, 0, length, stat.size - length);
      return buffer.toString("utf8");
    } finally {
      await handle.close();
    }
  } catch {
    return "";
  }
}

async function assertMetroInstanceRunning(instance) {
  if (!instance.exited && !instance.spawnError) return;
  const tail = await readLogTail(instance.logPath);
  throw new Error(
    `Storybook Metro exited before becoming ready (${instance.exitCode ?? instance.spawnError ?? "unknown exit"}). ${tail.slice(-2000)}`,
  );
}

async function waitForMetro(instance, options, dependencies) {
  const deadline = Date.now() + options.metroTimeoutMs;
  let consecutiveReadyChecks = 0;
  while (Date.now() <= deadline) {
    await assertMetroInstanceRunning(instance);
    const status = await dependencies.probeMetro(options.port);
    await assertMetroInstanceRunning(instance);
    consecutiveReadyChecks = status.ok ? consecutiveReadyChecks + 1 : 0;
    if (consecutiveReadyChecks >= 2) return status;
    await dependencies.delay(500);
  }
  throw new Error(
    `Storybook Metro did not become stably ready on port ${options.port} within ${options.metroTimeoutMs}ms`,
  );
}

async function waitForMetroToStop(options, dependencies) {
  const timeoutMs = Math.min(options.metroTimeoutMs, 15000);
  const deadline = Date.now() + timeoutMs;
  while (Date.now() <= deadline) {
    const status = await dependencies.probeMetro(options.port);
    if (!status.ok) return;
    await dependencies.delay(250);
  }
  throw new Error(
    `Metro on port ${options.port} remained reachable after the owned process was stopped. Refusing to start a replacement against a stale listener.`,
  );
}

async function startOwnedMetro(state, options, dependencies) {
  state.sequence += 1;
  const logPath = path.join(
    state.outputRoot,
    "diagnostics",
    `metro-${String(state.sequence).padStart(3, "0")}.log`,
  );
  const log = createWriteStream(logPath, { flags: "a" });
  const child = dependencies.spawn("pnpm", buildMetroStartArgs(options.port), {
    cwd: mobileRoot,
    windowsHide: true,
    detached: process.platform !== "win32",
    env: {
      ...process.env,
      CI: "1",
      EXPO_NO_TELEMETRY: "1",
      STORYBOOK_ENABLED: "true",
      EXPO_PUBLIC_STORYBOOK_ENABLED: "true",
    },
  });
  const instance = {
    number: state.sequence,
    pid: child.pid ?? null,
    logPath,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    exited: false,
    exitCode: null,
    signal: null,
    spawnError: null,
    child,
    log,
    exitPromise: null,
  };
  instance.exitPromise = new Promise((resolve) => {
    child.once("error", (error) => {
      instance.spawnError =
        error instanceof Error ? error.message : String(error);
    });
    child.once("close", (exitCode, signal) => {
      instance.exited = true;
      instance.exitCode = exitCode;
      instance.signal = signal;
      instance.finishedAt = new Date().toISOString();
      log.end();
      resolve();
    });
  });
  child.stdout?.pipe(log, { end: false });
  child.stderr?.pipe(log, { end: false });
  state.active = instance;
  state.ownership = "owned";
  state.instances.push(instance);
  console.log(`Starting Storybook Metro (log: ${logPath})`);
  await waitForMetro(instance, options, dependencies);
  return instance;
}

async function stopOwnedMetroInstance(instance, dependencies) {
  if (!instance || instance.exited) return;
  instance.stopRequestedAt = new Date().toISOString();
  if (process.platform === "win32" && instance.pid) {
    await dependencies.runCommand(
      "taskkill",
      ["/PID", String(instance.pid), "/T", "/F"],
      { timeoutMs: 15000 },
    );
  } else if (instance.pid) {
    try {
      process.kill(-instance.pid, "SIGTERM");
    } catch {
      instance.child.kill("SIGTERM");
    }
  } else {
    instance.child.kill("SIGTERM");
  }

  await Promise.race([instance.exitPromise, dependencies.delay(5000)]);
  if (!instance.exited) {
    if (process.platform === "win32" && instance.pid) {
      await dependencies.runCommand(
        "taskkill",
        ["/PID", String(instance.pid), "/T", "/F"],
        { timeoutMs: 10000 },
      );
    } else if (instance.pid) {
      try {
        process.kill(-instance.pid, "SIGKILL");
      } catch {
        instance.child.kill("SIGKILL");
      }
    }
    await Promise.race([instance.exitPromise, dependencies.delay(2000)]);
  }
}

async function initializeMetro(state, options, dependencies) {
  const existing = await dependencies.probeMetro(options.port);
  if (existing.ok) {
    state.ownership = "external";
    state.external = {
      detectedAt: new Date().toISOString(),
      port: options.port,
    };
    console.log(`Reusing Metro already running on port ${options.port}.`);
    return;
  }
  await startOwnedMetro(state, options, dependencies);
}

export async function restartOwnedMetro(state, options, dependencies) {
  if (state.ownership !== "owned") {
    throw new Error(
      `The Metro process on port ${options.port} was not started by this command, so it will not be restarted automatically. Restart it with Storybook enabled and rerun with --resume.`,
    );
  }
  await stopOwnedMetroInstance(state.active, dependencies);
  state.active = null;
  await waitForMetroToStop(options, dependencies);
  await startOwnedMetro(state, options, dependencies);
}

export function buildMetroStartArgs(port) {
  return [
    "exec",
    "expo",
    "start",
    "--dev-client",
    "--lan",
    "--port",
    String(port),
  ];
}

async function runArgent(dependencies, tool, args = [], timeoutMs = 20000) {
  return dependencies.runCommand("argent", ["run", tool, ...args, "--json"], {
    timeoutMs,
  });
}

function parseArgentPayload(result, label) {
  if (!result.ok) throw new Error(`${label}: ${commandFailure(result)}`);
  return extractEvaluationResult(parseArgentJson(result.stdout, label));
}

async function listArgentDevices(options, dependencies) {
  const command = await runArgent(dependencies, "list-devices", [], 30000);
  if (!command.ok) return { command, payload: null, device: null };
  try {
    const payload = parseArgentPayload(command, "argent list-devices");
    return {
      command,
      payload,
      device: selectArgentDevice(payload, options.device),
    };
  } catch (error) {
    return {
      command: {
        ...command,
        ok: false,
        stderr: error instanceof Error ? error.message : String(error),
      },
      payload: null,
      device: null,
    };
  }
}

async function discoverDevice(options, dependencies) {
  let argent = await listArgentDevices(options, dependencies);
  if (!argent.command.ok && argent.command.errorCode === "ENOENT") {
    throw new Error(
      "Argent is unavailable. Install it and ensure argent is on PATH.",
    );
  }
  if (argent.device) {
    return { device: argent.device, source: "argent", argent, adb: null };
  }

  const adb = await dependencies.runCommand("adb", ["devices"], {
    timeoutMs: 10000,
  });
  if (!adb.ok) {
    return { device: null, source: null, argent, adb };
  }
  const adbCandidate = selectAdbFallbackDevice(adb.stdout, options.device);
  if (!adbCandidate) {
    return { device: null, source: null, argent, adb };
  }

  argent = await listArgentDevices(options, dependencies);
  if (argent.device) {
    return { device: argent.device, source: "argent-retry", argent, adb };
  }
  const existingCandidate = (
    Array.isArray(argent.payload?.devices) ? argent.payload.devices : []
  ).find((candidate) => getDeviceId(candidate) === adbCandidate.serial);
  if (String(existingCandidate?.runtimeKind ?? "").toLowerCase() === "tv") {
    return { device: null, source: null, argent, adb };
  }
  return {
    device: adbCandidate,
    source: "adb-fallback",
    argent,
    adb,
  };
}

export function isWirelessSerial(serial) {
  return /(?::\d+|\._adb-tls-connect\._tcp)$/.test(String(serial ?? ""));
}

export function needsAdbDaemonRestart(result) {
  if (result?.ok) return false;
  const detail = commandFailure(result);
  return (
    result?.errorCode === "TIMEOUT" ||
    /daemon|cannot connect to adb|failed to start|protocol fault|server didn't ACK/i.test(
      detail,
    )
  );
}

async function restartAdbDaemon(knownSerial, diagnostics, dependencies) {
  const record = {
    startedAt: new Date().toISOString(),
    knownSerial: knownSerial ?? null,
    forcedTermination: false,
    commands: [],
    status: "running",
  };
  diagnostics.adbRecoveries.push(record);

  const kill = await dependencies.runCommand("adb", ["kill-server"], {
    timeoutMs: 5000,
  });
  record.commands.push({
    command: "adb kill-server",
    ...serializeCommandResult(kill),
  });
  if (!kill.ok && process.platform === "win32") {
    const forced = await dependencies.runCommand(
      "taskkill",
      ["/IM", "adb.exe", "/T", "/F"],
      { timeoutMs: 10000 },
    );
    record.forcedTermination = true;
    record.commands.push({
      command: "taskkill adb.exe",
      ...serializeCommandResult(forced),
    });
  }

  const start = await dependencies.runCommand("adb", ["start-server"], {
    timeoutMs: 15000,
  });
  record.commands.push({
    command: "adb start-server",
    ...serializeCommandResult(start),
  });
  if (!start.ok) {
    record.status = "failed";
    record.finishedAt = new Date().toISOString();
    throw new Error(`Unable to restart ADB: ${commandFailure(start)}`);
  }

  if (knownSerial && isWirelessSerial(knownSerial)) {
    const connect = await dependencies.runCommand(
      "adb",
      ["connect", knownSerial],
      {
        timeoutMs: 15000,
      },
    );
    record.commands.push({
      command: `adb connect ${knownSerial}`,
      ...serializeCommandResult(connect),
    });
  }

  const verify = await dependencies.runCommand("adb", ["devices"], {
    timeoutMs: 10000,
  });
  record.commands.push({
    command: "adb devices",
    ...serializeCommandResult(verify),
  });
  record.status = verify.ok ? "passed" : "failed";
  record.finishedAt = new Date().toISOString();
  if (!verify.ok) {
    throw new Error(`ADB is still unavailable: ${commandFailure(verify)}`);
  }
  return verify;
}

async function ensureAndroidTransport(deviceId, diagnostics, dependencies) {
  let devices = await dependencies.runCommand("adb", ["devices"], {
    timeoutMs: 10000,
  });
  if (needsAdbDaemonRestart(devices)) {
    devices = await restartAdbDaemon(deviceId, diagnostics, dependencies);
  }

  let selected = parseAdbDevices(devices.stdout).find(
    (entry) => entry.serial === deviceId,
  );
  if (selected?.state !== "device" && isWirelessSerial(deviceId)) {
    const connect = await dependencies.runCommand(
      "adb",
      ["connect", deviceId],
      {
        timeoutMs: 15000,
      },
    );
    diagnostics.adbCommands.push({
      command: `adb connect ${deviceId}`,
      ...serializeCommandResult(connect),
    });
    devices = await dependencies.runCommand("adb", ["devices"], {
      timeoutMs: 10000,
    });
    selected = parseAdbDevices(devices.stdout).find(
      (entry) => entry.serial === deviceId,
    );
  }
  if (!devices.ok || selected?.state !== "device") {
    throw new Error(
      `Android device ${deviceId} is ${selected?.state ?? "not listed"} after bounded ADB recovery. Reconnect or re-pair the transport, then rerun with --resume.`,
    );
  }
}

async function runAdb(dependencies, deviceId, args, timeoutMs = 10000) {
  return dependencies.runCommand("adb", ["-s", deviceId, ...args], {
    timeoutMs,
  });
}

async function readAndroidSetting(dependencies, deviceId, namespace, key) {
  const result = await runAdb(dependencies, deviceId, [
    "shell",
    "settings",
    "get",
    namespace,
    key,
  ]);
  const rawValue = result.ok ? String(result.stdout).trim() : null;
  return {
    ok: result.ok,
    value: rawValue === "null" || rawValue === "" ? null : rawValue,
    detail: result.ok ? null : commandFailure(result),
  };
}

async function writeAndroidSetting(
  dependencies,
  deviceId,
  namespace,
  key,
  value,
) {
  const operation = value === null || value === "null" ? "delete" : "put";
  const args = ["shell", "settings", operation, namespace, key];
  if (operation === "put") args.push(String(value));
  return runAdb(dependencies, deviceId, args);
}

async function captureAndroidState(state, options, dependencies) {
  if (state.captured) return;
  const reverse = await runAdb(dependencies, state.deviceId, [
    "reverse",
    "--list",
  ]);
  if (!reverse.ok) {
    throw new Error(
      `Unable to inspect existing ADB reverse mappings: ${commandFailure(reverse)}`,
    );
  }
  state.originalReverseMappings = parseReverseMappings(reverse.stdout);
  state.originalCaptureReverse =
    state.originalReverseMappings.find(
      (mapping) => mapping.local === `tcp:${options.port}`,
    ) ?? null;
  state.hadCaptureReverse =
    state.originalCaptureReverse?.remote === `tcp:${options.port}`;
  state.screenOffTimeout = await readAndroidSetting(
    dependencies,
    state.deviceId,
    "system",
    "screen_off_timeout",
  );
  state.stayOnWhilePluggedIn = await readAndroidSetting(
    dependencies,
    state.deviceId,
    "global",
    "stay_on_while_plugged_in",
  );
  state.captured = true;
}

async function ensureAndroidCaptureState(
  state,
  options,
  diagnostics,
  dependencies,
) {
  await ensureAndroidTransport(state.deviceId, diagnostics, dependencies);
  await captureAndroidState(state, options, dependencies);

  const wake = await runAdb(dependencies, state.deviceId, [
    "shell",
    "input",
    "keyevent",
    "KEYCODE_WAKEUP",
  ]);
  diagnostics.adbCommands.push({
    command: "wake device",
    ...serializeCommandResult(wake),
  });
  const dismiss = await runAdb(dependencies, state.deviceId, [
    "shell",
    "wm",
    "dismiss-keyguard",
  ]);
  diagnostics.adbCommands.push({
    command: "dismiss non-secure keyguard",
    ...serializeCommandResult(dismiss),
  });

  if (!state.settingsApplied) {
    if (state.screenOffTimeout.ok) {
      const timeout = await writeAndroidSetting(
        dependencies,
        state.deviceId,
        "system",
        "screen_off_timeout",
        "2147483647",
      );
      state.screenTimeoutApplied = timeout.ok;
      diagnostics.adbCommands.push({
        command: "extend screen timeout",
        ...serializeCommandResult(timeout),
      });
    } else {
      diagnostics.warnings.push(
        `Screen timeout was not changed because its original value could not be read: ${state.screenOffTimeout.detail}`,
      );
    }
    if (state.stayOnWhilePluggedIn.ok) {
      const stayOn = await writeAndroidSetting(
        dependencies,
        state.deviceId,
        "global",
        "stay_on_while_plugged_in",
        "7",
      );
      state.stayAwakeApplied = stayOn.ok;
      diagnostics.adbCommands.push({
        command: "stay awake while powered",
        ...serializeCommandResult(stayOn),
      });
    } else {
      diagnostics.warnings.push(
        `Stay-awake state was not changed because its original value could not be read: ${state.stayOnWhilePluggedIn.detail}`,
      );
    }
    state.settingsApplied = true;
  }

  for (const mapping of state.originalReverseMappings) {
    const restore = await runAdb(dependencies, state.deviceId, [
      "reverse",
      mapping.local,
      mapping.remote,
    ]);
    if (!restore.ok) {
      diagnostics.warnings.push(
        `Could not restore ADB reverse ${mapping.local} -> ${mapping.remote}: ${commandFailure(restore)}`,
      );
    }
  }

  const required = await runAdb(dependencies, state.deviceId, [
    "reverse",
    `tcp:${options.port}`,
    `tcp:${options.port}`,
  ]);
  if (!required.ok) {
    throw new Error(
      `Unable to configure ADB reverse for Metro: ${commandFailure(required)}`,
    );
  }
  state.captureReverseConfigured = true;
}

async function restoreAndroidState(state, options, diagnostics, dependencies) {
  if (!state?.captured) return;
  const record = { startedAt: new Date().toISOString(), commands: [] };
  diagnostics.cleanup.android = record;

  if (state.screenTimeoutApplied) {
    const timeout = await writeAndroidSetting(
      dependencies,
      state.deviceId,
      "system",
      "screen_off_timeout",
      state.screenOffTimeout.value,
    );
    record.commands.push({
      command: "restore screen timeout",
      ...serializeCommandResult(timeout),
    });
  }
  if (state.stayAwakeApplied) {
    const stayOn = await writeAndroidSetting(
      dependencies,
      state.deviceId,
      "global",
      "stay_on_while_plugged_in",
      state.stayOnWhilePluggedIn.value,
    );
    record.commands.push({
      command: "restore stay-awake setting",
      ...serializeCommandResult(stayOn),
    });
  }

  if (state.captureReverseConfigured && !state.hadCaptureReverse) {
    const restore = state.originalCaptureReverse
      ? await runAdb(dependencies, state.deviceId, [
          "reverse",
          state.originalCaptureReverse.local,
          state.originalCaptureReverse.remote,
        ])
      : await runAdb(dependencies, state.deviceId, [
          "reverse",
          "--remove",
          `tcp:${options.port}`,
        ]);
    record.commands.push({
      command: state.originalCaptureReverse
        ? `restore ${state.originalCaptureReverse.local} -> ${state.originalCaptureReverse.remote}`
        : `remove command-owned tcp:${options.port} reverse`,
      ...serializeCommandResult(restore),
    });
  }
  record.finishedAt = new Date().toISOString();
}

async function openAndroidUrl(
  dependencies,
  deviceId,
  appPackage,
  url,
  timeoutMs = 20000,
) {
  return runAdb(
    dependencies,
    deviceId,
    [
      "shell",
      "am",
      "start",
      "-W",
      "-a",
      "android.intent.action.VIEW",
      "-d",
      url,
      appPackage,
    ],
    timeoutMs,
  );
}

async function connectDebugger(deviceId, options, dependencies, deadline) {
  let lastDetail = "no debugger target";
  while (Date.now() <= deadline) {
    const metro = await dependencies.probeMetro(options.port);
    if (!metro.ok) {
      throw new Error(`Metro at port ${options.port} is not running`);
    }
    const connect = await runArgent(
      dependencies,
      "debugger-connect",
      ["--device_id", deviceId, "--port", String(options.port)],
      20000,
    );
    if (connect.ok) {
      const status = await runArgent(
        dependencies,
        "debugger-status",
        ["--device_id", deviceId, "--port", String(options.port)],
        15000,
      );
      if (status.ok) {
        try {
          const payload = parseArgentPayload(status, "argent debugger-status");
          if (
            payload?.connected === true ||
            String(payload?.status ?? "").toLowerCase() === "connected"
          ) {
            return;
          }
          lastDetail =
            payload?.detail ?? payload?.reason ?? "runtime not connected";
        } catch (error) {
          lastDetail = error instanceof Error ? error.message : String(error);
        }
      } else {
        lastDetail = commandFailure(status);
      }
    } else {
      lastDetail = commandFailure(connect);
    }
    await dependencies.delay(1500);
  }
  throw new Error(
    `The dev client did not connect to Metro within ${options.runtimeTimeoutMs}ms: ${lastDetail}`,
  );
}

async function waitForStorybookRuntime(
  deviceId,
  options,
  dependencies,
  deadline,
) {
  let lastDetail = "Storybook route is not mounted";
  let connectedCapabilityMisses = 0;
  while (Date.now() <= deadline) {
    const evaluation = await runArgent(
      dependencies,
      "debugger-evaluate",
      [
        "--device_id",
        deviceId,
        "--port",
        String(options.port),
        "--expression",
        STORYBOOK_RUNTIME_EXPRESSION,
      ],
      20000,
    );
    if (evaluation.ok) {
      try {
        const payload = parseArgentPayload(
          evaluation,
          "argent Storybook runtime probe",
        );
        if (
          payload?.hasChannel === true &&
          payload?.hasStoryIndex === true &&
          Array.isArray(payload?.storyIds) &&
          payload.storyIds.length > 0
        ) {
          return payload;
        }
        lastDetail =
          "the active runtime does not expose the Storybook channel/index";
        connectedCapabilityMisses += 1;
      } catch (error) {
        lastDetail = error instanceof Error ? error.message : String(error);
      }
    } else {
      lastDetail = commandFailure(evaluation);
    }
    if (connectedCapabilityMisses >= 15) {
      const error = new Error(
        "The connected Metro bundle does not expose the Storybook channel/index. Restart Metro with pnpm storybook:mobile, then resume the catalog.",
      );
      error.code = STORYBOOK_RUNTIME_NOT_ENABLED;
      throw error;
    }
    await dependencies.delay(1000);
  }
  throw new Error(
    `The Design System route did not expose Storybook within ${options.runtimeTimeoutMs}ms: ${lastDetail}`,
  );
}

async function launchStorybookRuntime({
  device,
  appConfig,
  options,
  diagnostics,
  dependencies,
}) {
  const deviceId = getDeviceId(device);
  const platform = String(device.platform).toLowerCase();
  const devClientUrl = buildDevClientUrl(appConfig.expo.slug, options.port);
  const designSystemUrl = buildDesignSystemUrl(appConfig.expo.scheme);
  const deadline = Date.now() + options.runtimeTimeoutMs;

  if (platform === "android") {
    const appPackage = appConfig.expo.android.package;
    const forceStop = await runAdb(dependencies, deviceId, [
      "shell",
      "am",
      "force-stop",
      appPackage,
    ]);
    diagnostics.adbCommands.push({
      command: `force-stop ${appPackage}`,
      ...serializeCommandResult(forceStop),
    });
    const openClient = await openAndroidUrl(
      dependencies,
      deviceId,
      appPackage,
      devClientUrl,
    );
    if (!openClient.ok) {
      throw new Error(
        `Unable to open the Storybook dev client: ${commandFailure(openClient)}`,
      );
    }
  } else if (platform === "ios") {
    const openClient = await dependencies.runCommand(
      "xcrun",
      ["simctl", "openurl", deviceId, devClientUrl],
      { timeoutMs: 20000 },
    );
    if (!openClient.ok) {
      throw new Error(
        `Unable to open the iOS Storybook dev client: ${commandFailure(openClient)}`,
      );
    }
  } else {
    throw new Error(
      `Unsupported Mobile Storybook platform: ${device.platform}`,
    );
  }

  await connectDebugger(deviceId, options, dependencies, deadline);

  if (platform === "android") {
    const openRoute = await openAndroidUrl(
      dependencies,
      deviceId,
      appConfig.expo.android.package,
      designSystemUrl,
    );
    if (!openRoute.ok) {
      throw new Error(
        `Unable to open the Design System route: ${commandFailure(openRoute)}`,
      );
    }
  } else {
    const openRoute = await dependencies.runCommand(
      "xcrun",
      ["simctl", "openurl", deviceId, designSystemUrl],
      { timeoutMs: 20000 },
    );
    if (!openRoute.ok) {
      throw new Error(
        `Unable to open the iOS Design System route: ${commandFailure(openRoute)}`,
      );
    }
  }

  return waitForStorybookRuntime(deviceId, options, dependencies, deadline);
}

function failedPreflightChecks(summary) {
  return (summary?.preflight?.checks ?? []).filter(
    (check) => check.status === "fail",
  );
}

export function analyzeCaptureFailure(summary, metroLog = "") {
  const checks = failedPreflightChecks(summary);
  const text = [
    summary?.error,
    summary?.infrastructureFailure?.detail,
    ...checks.map((check) => `${check.name}: ${check.detail}`),
    metroLog,
  ]
    .filter(Boolean)
    .join("\n");
  const adb =
    checks.some((check) => ["adb", "device-discovery"].includes(check.name)) ||
    /\badb\b.*(?:TIMEOUT|daemon|offline|unauthorized|transport|cannot connect)/i.test(
      text,
    );
  const emfile = /\bEMFILE\b|too many open files/i.test(text);
  const metro =
    emfile ||
    checks.some((check) => check.name === "metro") ||
    /Metro at port .*not running|ECONNREFUSED.*8081/i.test(text);
  const runtime =
    Boolean(summary?.infrastructureFailure) ||
    checks.some((check) =>
      ["runtime", "storybook-runtime", "screen-state"].includes(check.name),
    );
  return { adb, metro, runtime, emfile, detail: text.slice(-4000) };
}

export function shouldRestartOwnedMetro(metroState, metro, analysis) {
  return (
    metroState.ownership === "owned" && (!metro.ok || analysis.metro === true)
  );
}

export async function recoverEnvironment({
  summary,
  metroState,
  androidState,
  device,
  appConfig,
  options,
  diagnostics,
  dependencies,
}) {
  const logTail = metroState.active
    ? await readLogTail(metroState.active.logPath)
    : "";
  const analysis = analyzeCaptureFailure(summary, logTail);
  const record = {
    number: diagnostics.recoveries.length + 1,
    startedAt: new Date().toISOString(),
    analysis,
    status: "running",
  };
  diagnostics.recoveries.push(record);
  console.log(
    `Recovering capture environment (${record.number}/${options.maxRecoveries})...`,
  );

  try {
    if (String(device.platform).toLowerCase() === "android") {
      await ensureAndroidTransport(
        getDeviceId(device),
        diagnostics,
        dependencies,
      );
    }

    const metro = await dependencies.probeMetro(options.port);
    const restartMetro = shouldRestartOwnedMetro(metroState, metro, analysis);
    if (restartMetro) {
      await restartOwnedMetro(metroState, options, dependencies);
      record.metroRestarted = true;
      record.metroRestartReason = !metro.ok
        ? "unreachable"
        : analysis.emfile
          ? "emfile"
          : "metro-failure";
    } else if (!metro.ok) {
      const error = new Error(
        `External Metro on port ${options.port} stopped; it will not be restarted by this command.`,
      );
      error.recoverable = false;
      throw error;
    } else {
      record.metroRestarted = false;
      record.metroRestartReason = null;
    }

    if (androidState) {
      await ensureAndroidCaptureState(
        androidState,
        options,
        diagnostics,
        dependencies,
      );
    }

    const launchRuntime = () =>
      launchStorybookRuntime({
        device,
        appConfig,
        options,
        diagnostics,
        dependencies,
      });
    try {
      await launchRuntime();
    } catch (error) {
      const latestMetro = await dependencies.probeMetro(options.port);
      const canRestartOwnedMetro =
        metroState.ownership === "owned" &&
        record.metroRestarted !== true &&
        (!latestMetro.ok || error?.code === STORYBOOK_RUNTIME_NOT_ENABLED);
      if (!canRestartOwnedMetro) {
        if (
          metroState.ownership !== "owned" &&
          error?.code === STORYBOOK_RUNTIME_NOT_ENABLED
        ) {
          error.recoverable = false;
        }
        throw error;
      }

      record.runtimeLaunchFailure =
        error instanceof Error ? error.message : String(error);
      await restartOwnedMetro(metroState, options, dependencies);
      record.metroRestarted = true;
      record.metroRestartReason = latestMetro.ok
        ? "storybook-capability-missing"
        : "became-unreachable";
      await launchRuntime();
    }
    record.status = "passed";
  } catch (error) {
    record.status = "failed";
    record.error = error instanceof Error ? error.message : String(error);
    throw error;
  } finally {
    record.finishedAt = new Date().toISOString();
  }
}

export async function recoverEnvironmentWithinBudget(
  context,
  recover = recoverEnvironment,
) {
  const maximum = context.options.maxRecoveries;
  const alreadyUsed = context.diagnostics.recoveries.length;
  const remaining = Math.max(0, maximum - alreadyUsed);
  if (remaining === 0) {
    throw new Error(
      `Capture recovery budget exhausted (${maximum}/${maximum})`,
    );
  }

  let lastError = null;
  for (let attempt = 0; attempt < remaining; attempt += 1) {
    try {
      return await recover(context);
    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));
      const used = alreadyUsed + attempt + 1;
      if (error?.recoverable === false || used >= maximum) throw lastError;
      console.warn(
        `Recovery setup failed (${used}/${maximum}): ${lastError.message}`,
      );
      await context.dependencies.delay(Math.min(1000 * (attempt + 1), 3000));
    }
  }
  throw lastError ?? new Error("Capture recovery failed");
}

async function importUnrecordedAttempts(outputRoot, manifest, manifestPath) {
  const attemptsRoot = path.join(outputRoot, "_attempts");
  const names = await fs.readdir(attemptsRoot).catch(() => []);
  const recorded = new Set(manifest.attempts.map((attempt) => attempt.number));
  for (const name of names.sort()) {
    const attemptNumber = Number(name);
    if (!Number.isInteger(attemptNumber) || recorded.has(attemptNumber))
      continue;
    const summaryPath = path.join(attemptsRoot, name, "summary.json");
    if (!(await pathExists(summaryPath))) continue;
    const summary = await readJson(summaryPath);
    await mergeCaptureAttempt({
      manifest,
      summary,
      attemptNumber,
      outputRoot,
    });
    await writeJsonAtomic(manifestPath, manifest);
    recorded.add(attemptNumber);
  }
  return names;
}

function manifestOptions(options) {
  return {
    device: options.device,
    port: options.port,
    storyPrefix: options.storyPrefix,
    storyIds: options.storyIds,
    groups: options.groups,
    limit: options.limit,
    waitMs: options.waitMs,
    selectionTimeoutMs: options.selectionTimeoutMs,
    scale: options.scale,
    trees: options.trees,
    screenIdle: options.screenIdle,
    screenIdleTimeoutMs: options.screenIdleTimeoutMs,
  };
}

function printPreflightFailures(preflight) {
  for (const check of preflight.checks.filter(
    (item) => item.status === "fail",
  )) {
    console.error(`${check.name}: ${check.detail}`);
    if (check.guidance) console.error(`  ${check.guidance}`);
  }
}

async function writeDiagnostics(outputRoot, diagnostics, metroState) {
  diagnostics.updatedAt = new Date().toISOString();
  diagnostics.metro = {
    ownership: metroState.ownership,
    external: metroState.external,
    instances: metroState.instances.map((instance) => ({
      number: instance.number,
      pid: instance.pid,
      logPath: instance.logPath,
      startedAt: instance.startedAt,
      finishedAt: instance.finishedAt,
      exited: instance.exited,
      exitCode: instance.exitCode,
      signal: instance.signal,
      spawnError: instance.spawnError,
      stopRequestedAt: instance.stopRequestedAt ?? null,
      termination: instance.stopRequestedAt
        ? "runner-requested"
        : instance.exited
          ? "unexpected"
          : "running",
    })),
  };
  await writeJsonAtomic(
    path.join(outputRoot, "diagnostics", "diagnostics.json"),
    diagnostics,
  );
}

export async function captureStorybookCatalog(
  rawOptions,
  dependencies = createDependencies(),
) {
  const options = { ...DEFAULT_OPTIONS, ...(rawOptions ?? {}) };
  const outputRoot = await resolveOutputRoot(options);
  const prepared = await prepareCatalogDirectory(outputRoot, options.resume);
  const diagnosticsRoot = path.join(outputRoot, "diagnostics");
  const existingDiagnosticNames = await fs.readdir(diagnosticsRoot);
  const previousDiagnostics = options.resume
    ? await readJson(path.join(diagnosticsRoot, "diagnostics.json")).catch(
        () => null,
      )
    : null;
  let manifest = prepared.manifest;
  if (manifest?.options) {
    // Replay the recorded scope before validating the live index. New CLI
    // filters must not hide added stories or widen a bounded capture.
    options.storyPrefix = manifest.options.storyPrefix ?? null;
    options.storyIds = manifest.options.storyIds ?? [];
    options.groups = manifest.options.groups ?? [];
    options.limit = manifest.options.limit ?? null;
    options.scale = manifest.options.scale ?? options.scale;
    options.trees = manifest.options.trees ?? options.trees;
  }
  let taxonomy = null;
  let reports = null;
  let appConfig = null;
  let device = null;
  const diagnostics = {
    target: "mobile-storybook-catalog",
    startedAt: new Date().toISOString(),
    updatedAt: null,
    outputRoot,
    status: "running",
    deviceDiscovery: [],
    adbCommands: [],
    adbRecoveries: [],
    recoveries: [],
    warnings: [],
    cleanup: {},
    error: null,
    previousRuns: previousDiagnostics
      ? [
          ...(previousDiagnostics.previousRuns ?? []),
          {
            startedAt: previousDiagnostics.startedAt ?? null,
            finishedAt: previousDiagnostics.finishedAt ?? null,
            status: previousDiagnostics.status ?? null,
            deviceDiscovery: previousDiagnostics.deviceDiscovery ?? [],
            adbRecoveries: previousDiagnostics.adbRecoveries ?? [],
            recoveries: previousDiagnostics.recoveries ?? [],
            warnings: previousDiagnostics.warnings ?? [],
            cleanup: previousDiagnostics.cleanup ?? {},
            metro: previousDiagnostics.metro ?? null,
            error: previousDiagnostics.error ?? null,
          },
        ]
      : [],
  };
  const metroState = {
    outputRoot,
    ownership: null,
    external: null,
    sequence: latestMetroLogSequence(existingDiagnosticNames),
    active: null,
    instances: [],
  };
  let androidState = null;
  let finalError = null;

  console.log(`Mobile Storybook catalog output: ${outputRoot}`);
  try {
    taxonomy = validateCatalogTaxonomy(await readJson(taxonomyPath));
    appConfig = await readJson(appConfigPath);
    await initializeMetro(metroState, options, dependencies);

    let discovery = await discoverDevice(options, dependencies);
    diagnostics.deviceDiscovery.push({
      at: new Date().toISOString(),
      source: discovery.source,
      deviceId: getDeviceId(discovery.device),
      argent: serializeCommandResult(discovery.argent.command),
      adb: discovery.adb ? serializeCommandResult(discovery.adb) : null,
    });
    if (!discovery.device && needsAdbDaemonRestart(discovery.adb)) {
      await restartAdbDaemon(options.device, diagnostics, dependencies);
      discovery = await discoverDevice(options, dependencies);
      diagnostics.deviceDiscovery.push({
        at: new Date().toISOString(),
        source: discovery.source,
        deviceId: getDeviceId(discovery.device),
        argent: serializeCommandResult(discovery.argent.command),
        adb: discovery.adb ? serializeCommandResult(discovery.adb) : null,
      });
    }
    if (!discovery.device) {
      throw new Error(
        "No ready phone/tablet was discovered. Connect and unlock a device, verify adb devices, then rerun this command with --resume.",
      );
    }

    device = discovery.device;
    const deviceId = getDeviceId(device);
    console.log(
      `Using ${String(device.platform).toLowerCase()} device ${deviceId}.`,
    );
    if (String(device.platform).toLowerCase() === "android") {
      androidState = {
        deviceId,
        captured: false,
        settingsApplied: false,
        captureReverseConfigured: false,
        originalReverseMappings: [],
        originalCaptureReverse: null,
        hadCaptureReverse: false,
        screenOffTimeout: null,
        stayOnWhilePluggedIn: null,
        screenTimeoutApplied: false,
        stayAwakeApplied: false,
      };
      await ensureAndroidCaptureState(
        androidState,
        options,
        diagnostics,
        dependencies,
      );
    }

    await launchStorybookRuntime({
      device,
      appConfig,
      options,
      diagnostics,
      dependencies,
    });

    const preflight = await preflightMobileStorybook(
      {
        ...options,
        device: deviceId,
      },
      {
        runCommand: dependencies.runCommand,
        probeMetro: dependencies.probeMetro,
      },
    );
    if (!preflight.ok) {
      printPreflightFailures(preflight);
      throw new Error(
        "Mobile Storybook preflight remained blocked after automatic setup.",
      );
    }

    if (manifest) {
      if (path.resolve(manifest.outputRoot) !== outputRoot) {
        throw new Error(
          "This catalog was moved after capture. Resume it at its original absolute output path or start a new catalog.",
        );
      }
      assertResumeCompatible(manifest, preflight.storyEntries, taxonomy);
      manifest.runtime = {
        ...manifest.runtime,
        resumedAt: new Date().toISOString(),
        deviceId,
        platform: String(device.platform).toLowerCase(),
        discoverySource: discovery.source,
        metroPort: options.port,
        metroOwnership: metroState.ownership,
        preflightChecks: preflight.checks,
      };
    } else {
      manifest = createCatalogManifest({
        outputRoot,
        entries: preflight.storyEntries,
        taxonomy,
        options: manifestOptions(options),
        runtime: {
          deviceId,
          platform: String(device.platform).toLowerCase(),
          discoverySource: discovery.source,
          metroPort: options.port,
          metroOwnership: metroState.ownership,
          preflightChecks: preflight.checks,
        },
      });
      await writeJsonAtomic(prepared.manifestPath, manifest);
    }

    let existingAttemptNames = await importUnrecordedAttempts(
      outputRoot,
      manifest,
      prepared.manifestPath,
    );
    if (options.resume) {
      const resumeVerification = await verifyCatalogArtifacts(
        manifest,
        outputRoot,
      );
      const invalidIds = markInvalidArtifactsPending(
        manifest,
        resumeVerification,
      );
      if (invalidIds.length > 0) {
        diagnostics.warnings.push(
          `Resume validation returned ${invalidIds.length} Storybook IDs to the pending queue.`,
        );
        await writeJsonAtomic(prepared.manifestPath, manifest);
      }
    }
    let attemptBudget = options.maxRecoveries + 1;
    while (getPendingStoryIds(manifest).length > 0 && attemptBudget > 0) {
      const pending = getPendingStoryIds(manifest);
      const attemptNumber = nextAttemptNumber(manifest, existingAttemptNames);
      const attemptDirectory = path.join(
        outputRoot,
        "_attempts",
        String(attemptNumber).padStart(3, "0"),
      );
      console.log(
        `Capture attempt ${attemptNumber}: ${pending.length} pending stories.`,
      );
      const summary = await captureMobileStorybook(
        {
          device: deviceId,
          port: options.port,
          output: attemptDirectory,
          storyIds: pending,
          waitMs: options.waitMs,
          selectionTimeoutMs: options.selectionTimeoutMs,
          scale: options.scale,
          trees: options.trees,
          screenIdle: options.screenIdle,
          screenIdleTimeoutMs: options.screenIdleTimeoutMs,
        },
        {
          runCommand: dependencies.runCommand,
          probeMetro: dependencies.probeMetro,
        },
      );
      await mergeCaptureAttempt({
        manifest,
        summary,
        attemptNumber,
        outputRoot,
      });
      await writeJsonAtomic(prepared.manifestPath, manifest);
      existingAttemptNames = [
        ...existingAttemptNames,
        String(attemptNumber).padStart(3, "0"),
      ];
      diagnostics.lastCapture = {
        attemptNumber,
        status: summary.status,
        captured: summary.captured,
        failed: summary.failed,
        skipped: summary.skipped,
        infrastructureFailure: summary.infrastructureFailure,
      };
      await writeDiagnostics(outputRoot, diagnostics, metroState);
      attemptBudget -= 1;

      if (getPendingStoryIds(manifest).length === 0 || attemptBudget === 0) {
        break;
      }
      await recoverEnvironmentWithinBudget({
        summary,
        metroState,
        androidState,
        device,
        appConfig,
        options,
        diagnostics,
        dependencies,
      });
      await writeDiagnostics(outputRoot, diagnostics, metroState);
    }

    manifest.captured = manifest.stories.filter(
      (story) => story.status === "captured",
    ).length;
    manifest.missing = manifest.expected - manifest.captured;
    delete manifest.error;
    reports = await writeCatalogReports({ manifest, outputRoot, taxonomy });
    manifest.status =
      reports.verification.status === "passed" ? "passed" : "partial";
    manifest.reports = reports.paths;
    manifest.finishedAt = new Date().toISOString();
    manifest.updatedAt = manifest.finishedAt;
    await writeJsonAtomic(prepared.manifestPath, manifest);
    diagnostics.status = manifest.status;
  } catch (error) {
    finalError = error instanceof Error ? error : new Error(String(error));
    diagnostics.status = "failed";
    diagnostics.error = finalError.message;
    if (manifest) {
      manifest.status = "failed";
      manifest.error = finalError.message;
      manifest.finishedAt = new Date().toISOString();
      manifest.updatedAt = manifest.finishedAt;
      if (taxonomy && !reports) {
        try {
          reports = await writeCatalogReports({
            manifest,
            outputRoot,
            taxonomy,
          });
          manifest.reports = reports.paths;
        } catch (reportError) {
          diagnostics.warnings.push(
            `Catalog report generation failed: ${reportError instanceof Error ? reportError.message : String(reportError)}`,
          );
        }
      }
      await writeJsonAtomic(prepared.manifestPath, manifest).catch(() => {});
    }
  } finally {
    if (metroState.ownership === "owned" && device && appConfig) {
      const platform = String(device.platform).toLowerCase();
      const deviceId = getDeviceId(device);
      const closeApp =
        platform === "android"
          ? await runAdb(dependencies, deviceId, [
              "shell",
              "am",
              "force-stop",
              appConfig.expo.android.package,
            ]).catch((error) => ({
              ok: false,
              errorCode: "CLEANUP_ERROR",
              stderr: error instanceof Error ? error.message : String(error),
            }))
          : await dependencies
              .runCommand(
                "xcrun",
                [
                  "simctl",
                  "terminate",
                  deviceId,
                  appConfig.expo.ios.bundleIdentifier,
                ],
                { timeoutMs: 10000 },
              )
              .catch((error) => ({
                ok: false,
                errorCode: "CLEANUP_ERROR",
                stderr: error instanceof Error ? error.message : String(error),
              }));
      diagnostics.cleanup.app = {
        command:
          platform === "android"
            ? `force-stop ${appConfig.expo.android.package}`
            : `terminate ${appConfig.expo.ios.bundleIdentifier}`,
        ...serializeCommandResult(closeApp),
      };
    }
    if (androidState) {
      await restoreAndroidState(
        androidState,
        options,
        diagnostics,
        dependencies,
      ).catch((error) => {
        diagnostics.warnings.push(
          `Android state cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      });
    }
    if (metroState.ownership === "owned") {
      await stopOwnedMetroInstance(metroState.active, dependencies).catch(
        (error) => {
          diagnostics.warnings.push(
            `Metro cleanup failed: ${error instanceof Error ? error.message : String(error)}`,
          );
        },
      );
    }
    diagnostics.finishedAt = new Date().toISOString();
    await writeDiagnostics(outputRoot, diagnostics, metroState).catch(() => {});
  }

  if (finalError) throw finalError;
  return { outputRoot, manifest, diagnostics, reports };
}

function usage() {
  return `Usage: pnpm storybook:mobile:capture:catalog -- [options]

Starts or reuses Storybook Metro, opens the dev client and Design System route,
captures the live Mobile Storybook index, retries bounded infrastructure failures,
and stores canonical screenshots by business area and scenario.

Options:
  --device <id>                   Argent/ADB device ID (auto-select by default)
  --port <port>                   Metro port (default: 8081)
  --output <dir>                  Output directory (default: Desktop timestamp folder)
  --resume                        Continue an existing --output catalog
  --story-prefix <prefix>         Capture only matching runtime Story IDs
  --story-id <id>                 Capture one exact Story ID (repeatable)
  --group <title>                 Capture one title group (repeatable)
  --limit <count>                 Limit stories for a bounded probe
  --wait-ms <ms>                  Initial wait after selection (default: 1000)
  --selection-timeout-ms <ms>     Story settle timeout (default: 30000)
  --runtime-timeout-ms <ms>       Dev-client startup timeout (default: 180000)
  --metro-timeout-ms <ms>         Metro startup timeout (default: 120000)
  --max-recoveries <count>        Bounded retry/recovery count (default: 5)
  --scale <0.01-1>                Screenshot scale (default: 1)
  --trees                         Save accessibility trees
  --screen-idle                   Await native screen idle before capture
  --screen-idle-timeout-ms <ms>   Screen-idle timeout (default: 3000)
`;
}

async function runCli() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }
  const result = await captureStorybookCatalog(options);
  console.log(
    `Captured ${result.manifest.captured}/${result.manifest.expected} Mobile stories.`,
  );
  console.log(`Catalog: ${result.outputRoot}`);
  if (result.reports) {
    console.log(`Gallery: ${result.reports.paths.gallery}`);
    console.log(`Verification: ${result.reports.paths.verification}`);
  }
  if (result.manifest.status !== "passed") {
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
