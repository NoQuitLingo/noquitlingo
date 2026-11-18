#!/usr/bin/env node

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { spawnSync } from "node:child_process";

import {
  parseAdbDevices,
  selectAdbFallbackDevice,
} from "../apps/mobile/scripts/android-device-discovery.mjs";

const args = new Map();
for (let index = 2; index < process.argv.length; index += 1) {
  const key = process.argv[index];
  if (!key.startsWith("--")) {
    throw new Error(`Unexpected argument: ${key}`);
  }
  const value = process.argv[index + 1];
  if (!value || value.startsWith("--")) {
    args.set(key, true);
  } else {
    args.set(key, value);
    index += 1;
  }
}

if (args.has("--help")) {
  console.log(`Usage: node scripts/verify_mobile_epub_css_semantics.mjs [options]

Verifies the mounted Mobile E2E Reading Fixture through the live React Native
runtime. Seed/index the isolated backend, run the focused Maestro flow, and leave
the fixture reader open before invoking this command.

Options:
  --device <serial>       Argent/ADB device id (auto-selects one Android device)
  --metro-port <port>     Metro debugger port (default: 8081)
  --output <path>         JSON evidence path
  --screenshot <path>     Optional live-device screenshot path
`);
  process.exit(0);
}

const metroPort = String(args.get("--metro-port") ?? "8081");
const outputPath = resolve(
  String(
    args.get("--output") ??
      ".local/e2e-css-evidence/mobile-runtime-semantics.json",
  ),
);
const screenshotPath = args.get("--screenshot")
  ? resolve(String(args.get("--screenshot")))
  : null;

function runArgent(tool, toolArgs = [], { parseJson = true } = {}) {
  const commandArgs = ["run", tool, ...toolArgs];
  const windowsArgentCli = resolve(
    dirname(process.execPath),
    "node_modules/@swmansion/argent/dist/cli.js",
  );
  const executable =
    process.platform === "win32" && existsSync(windowsArgentCli)
      ? process.execPath
      : "argent";
  const executableArgs =
    executable === process.execPath
      ? [windowsArgentCli, ...commandArgs]
      : commandArgs;
  const result = spawnSync(executable, executableArgs, {
    encoding: "utf8",
    windowsHide: true,
  });
  if (result.status !== 0) {
    throw new Error(
      `argent ${commandArgs.join(" ")} failed:\n${result.stderr || result.stdout || result.error?.message}`,
    );
  }
  if (!parseJson) {
    return result.stdout;
  }
  try {
    return JSON.parse(result.stdout);
  } catch (error) {
    throw new Error(
      `argent ${tool} returned invalid JSON: ${error.message}\n${result.stdout}`,
    );
  }
}

function readyArgentAndroidDevices(payload, configured) {
  return (Array.isArray(payload?.devices) ? payload.devices : []).filter(
    (device) =>
      device.platform === "android" &&
      device.state === "device" &&
      (!configured || device.serial === configured),
  );
}

function selectDevice() {
  const configured = args.get("--device");
  let devices = readyArgentAndroidDevices(
    runArgent("list-devices"),
    configured,
  );
  if (devices.length === 1) {
    return devices[0].serial;
  }

  const adbResult = spawnSync("adb", ["devices"], {
    encoding: "utf8",
    timeout: 10_000,
    windowsHide: true,
  });
  const readyAdbDevices =
    adbResult.status === 0
      ? parseAdbDevices(adbResult.stdout).filter(
          ({ serial, state }) =>
            state === "device" && (!configured || serial === configured),
        )
      : [];
  const adbFallback =
    readyAdbDevices.length === 1
      ? selectAdbFallbackDevice(adbResult.stdout, configured)
      : null;

  if (adbFallback) {
    devices = readyArgentAndroidDevices(runArgent("list-devices"), configured);
    if (devices.length === 1) {
      return devices[0].serial;
    }
    console.warn(
      `Argent returned an empty Android device list twice; using ready ADB serial ${adbFallback.serial}.`,
    );
    return adbFallback.serial;
  }

  throw new Error(
    `Expected exactly one connected Android device; Argent found ${devices.length} and ADB found ${readyAdbDevices.length}. Pass --device.`,
  );
}

function requireRecord(records, testIDPrefix, text) {
  const record = records.find(
    (candidate) =>
      (candidate.testID === testIDPrefix ||
        candidate.testID.startsWith(`${testIDPrefix} `)) &&
      candidate.text === text,
  );
  if (!record) {
    throw new Error(`Missing live Text record ${testIDPrefix} (${text})`);
  }
  return record;
}

function numericFontWeight(value) {
  if (value === "bold") return 700;
  const parsed = Number.parseInt(String(value), 10);
  return Number.isFinite(parsed) ? parsed : 400;
}

function translateY(style) {
  for (const transform of style.transform ?? []) {
    if (typeof transform?.translateY === "number") {
      return transform.translateY;
    }
  }
  return 0;
}

const device = selectDevice();
const descriptionResult = runArgent("describe", ["--udid", device]);
const description = descriptionResult.description ?? "";
if (!description.includes('id="token-4-h2o')) {
  throw new Error(
    "The fixture reader is not open at the CSS vertical-alignment proof",
  );
}
for (const hiddenMarker of [
  "CSS HIDDEN LEAK MARKER",
  "CSS INVISIBLE LEAK MARKER",
]) {
  if (description.includes(hiddenMarker)) {
    throw new Error(
      `Hidden EPUB text leaked into the native view: ${hiddenMarker}`,
    );
  }
}

runArgent("debugger-connect", ["--device_id", device, "--port", metroPort]);

const expression = `(() => {
  const hook = globalThis.__REACT_DEVTOOLS_GLOBAL_HOOK__;
  if (!hook?.getFiberRoots || !hook?.resolveRNStyle) {
    throw new Error("React Native DevTools hook is unavailable");
  }
  const records = [];
  const hidden = [];
  const seen = new Set();
  const stack = [];
  for (const rendererId of hook.renderers.keys()) {
    for (const root of hook.getFiberRoots(rendererId)) stack.push(root.current);
  }
  while (stack.length) {
    const fiber = stack.pop();
    if (!fiber || seen.has(fiber)) continue;
    seen.add(fiber);
    const props = fiber.memoizedProps || {};
    const text = typeof props.children === "string" ? props.children : null;
    const type = typeof fiber.type === "string"
      ? fiber.type
      : fiber.type?.displayName || fiber.type?.name || null;
    if (text && (text.includes("CSS HIDDEN LEAK MARKER") || text.includes("CSS INVISIBLE LEAK MARKER"))) {
      hidden.push({ text, testID: props.testID || null, type });
    }
    if (type === "Text" && typeof props.testID === "string" && /^token-(3|4)-/.test(props.testID) && text) {
      records.push({
        style: hook.resolveRNStyle(props.style),
        testID: props.testID,
        text,
      });
    }
    if (fiber.sibling) stack.push(fiber.sibling);
    if (fiber.child) stack.push(fiber.child);
  }
  return { hidden, records };
})()`;
const evaluation = runArgent("debugger-evaluate", [
  "--device_id",
  device,
  "--port",
  metroPort,
  "--expression",
  expression,
]);
const { hidden, records } = evaluation.result;
if (hidden.length > 0) {
  throw new Error(
    `Hidden EPUB text exists in mounted fibers: ${JSON.stringify(hidden)}`,
  );
}

const emphasis = requireRecord(records, "token-3-italic", "italic");
if (emphasis.style.fontStyle !== "italic") {
  throw new Error(`Expected italic emphasis; got ${emphasis.style.fontStyle}`);
}
const strong = requireRecord(records, "token-3-bold", "bold");
if (numericFontWeight(strong.style.fontWeight) < 600) {
  throw new Error(`Expected bold weight; got ${strong.style.fontWeight}`);
}
const underline = requireRecord(records, "token-3-underline", "underline");
if (!String(underline.style.textDecorationLine).includes("underline")) {
  throw new Error(
    `Expected underline decoration; got ${underline.style.textDecorationLine}`,
  );
}
const strike = requireRecord(records, "token-3-strike", "strike");
if (!String(strike.style.textDecorationLine).includes("line-through")) {
  throw new Error(
    `Expected line-through decoration; got ${strike.style.textDecorationLine}`,
  );
}
const superscript = requireRecord(records, "token-4-x2", "2");
if (!(superscript.style.fontSize < 18 && translateY(superscript.style) < 0)) {
  throw new Error(
    `Expected raised, reduced superscript; got ${JSON.stringify(superscript.style)}`,
  );
}
const subscript = requireRecord(records, "token-4-h2o", "2");
if (!(subscript.style.fontSize < 18 && translateY(subscript.style) > 0)) {
  throw new Error(
    `Expected lowered, reduced subscript; got ${JSON.stringify(subscript.style)}`,
  );
}

const evidence = {
  appName: evaluation.appName,
  device,
  deviceName: evaluation.deviceName,
  hidden,
  records,
  verifiedAt: new Date().toISOString(),
};
mkdirSync(dirname(outputPath), { recursive: true });
writeFileSync(outputPath, `${JSON.stringify(evidence, null, 2)}\n`, "utf8");

if (screenshotPath) {
  mkdirSync(dirname(screenshotPath), { recursive: true });
  runArgent("screenshot", ["--udid", device, "--out", screenshotPath], {
    parseJson: false,
  });
}

console.log(
  `Verified live Mobile EPUB CSS semantics on ${evaluation.deviceName}.`,
);
console.log(`Evidence: ${outputPath}`);
if (screenshotPath) console.log(`Screenshot: ${screenshotPath}`);
