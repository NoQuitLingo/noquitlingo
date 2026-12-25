import assert from "node:assert/strict";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { withDesktopSession } from "./desktop-session.mjs";
import {
  checkRecordingTools,
  recordPage,
  recordingViewport,
} from "./recording.mjs";
import { scenarios } from "./scenarios/index.mjs";

const defaultOutputRoot = join(tmpdir(), "noquitlingo-desktop-recordings");
const backendVariable = "NOQUITLINGO_DESKTOP_RECORDING_BACKEND_URL";
const emailVariable = "NOQUITLINGO_DESKTOP_RECORDING_EMAIL";
const passwordVariable = "NOQUITLINGO_DESKTOP_RECORDING_PASSWORD";

function requiredEnvironment(name) {
  const value = process.env[name];
  assert(value?.trim(), `${name} is required`);
  return value;
}

function readBackendOrigin() {
  const value = requiredEnvironment(backendVariable);
  let url;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${backendVariable} must be a backend origin`);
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

async function recordJourney(scenario, outputRoot) {
  const backendOrigin = readBackendOrigin();
  const credentials = scenario.requiresCredentials
    ? {
        email: requiredEnvironment(emailVariable).trim(),
        password: requiredEnvironment(passwordVariable),
      }
    : undefined;
  const secrets = [
    process.env[emailVariable],
    credentials?.email,
    process.env[passwordVariable],
  ].filter(Boolean);
  delete process.env[emailVariable];
  delete process.env[passwordVariable];
  // Playwright debug logs can contain form values. Clear these before import.
  delete process.env.DEBUG;
  delete process.env.PWDEBUG;
  const { createSafeElectronEnvironment, redactActivityArtifact } =
    await import("../activity-journey-runner-lib.mjs");
  const environment = createSafeElectronEnvironment({}, secrets);
  for (const name of Object.keys(process.env)) {
    if (!Object.hasOwn(environment, name)) delete process.env[name];
  }
  await checkRecordingTools();

  mkdirSync(outputRoot, { recursive: true });
  const output = mkdtempSync(join(outputRoot, `${scenario.id}-`));
  const scratch = mkdtempSync(
    join(tmpdir(), "noquitlingo-desktop-recording-state-"),
  );
  const started = performance.now();
  const receipt = {
    scenario: scenario.id,
    backendOrigin,
    viewport: recordingViewport,
    startedAt: new Date().toISOString(),
    checkpoints: [],
  };
  const checkpoint = (name, details = {}) => {
    receipt.checkpoints.push({
      name,
      elapsedMs: Math.round(performance.now() - started),
      ...details,
    });
    console.log(name);
  };

  console.log(`Desktop recording output ${output}`);
  try {
    try {
      await withDesktopSession(
        { backendOrigin, scratch, environment },
        async ({ page, appOrigin, electronVersion }) => {
          receipt.electronVersion = electronVersion;
          checkpoint("electron-ready", { rendererOrigin: appOrigin });
          const context = {
            page,
            appOrigin,
            backendOrigin,
            credentials,
            checkpoint,
          };
          const prepared = await scenario.prepare?.(context);
          receipt.video = await recordPage(
            page,
            join(output, `${scenario.id}.mp4`),
            async () => {
              checkpoint("recording-started");
              await delay(1100);
              await scenario.run(context, prepared);
              await delay(2500);
            },
          );
          checkpoint("video-verified");
        },
      );
    } finally {
      rmSync(scratch, {
        recursive: true,
        force: true,
        maxRetries: 4,
        retryDelay: 250,
      });
    }
    receipt.result = "passed";
  } catch (error) {
    receipt.result = "failed";
    receipt.error = redactActivityArtifact(String(error.message), { secrets });
    throw new Error(receipt.error);
  } finally {
    receipt.temporaryProfileRemoved = !existsSync(scratch);
    const safeReceipt = redactActivityArtifact(receipt, { secrets });
    writeFileSync(
      join(output, "receipt.json"),
      JSON.stringify(safeReceipt, null, 2) + "\n",
    );
  }
  console.log(receipt.video.path);
}

async function main() {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      "output-dir": { type: "string" },
      help: { type: "boolean" },
      list: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(`Usage
  pnpm --filter @noquitlingo/desktop record:journey <scenario> [--output-dir PATH]
  pnpm --filter @noquitlingo/desktop record:journey --list
  pnpm --filter @noquitlingo/desktop record:login-podcasts [--output-dir PATH]

Set ${backendVariable}. Password sign-in scenarios also need ${emailVariable} and ${passwordVariable}.
The default output base is ${defaultOutputRoot}.`);
    return;
  }
  if (values.list) {
    for (const { id, description } of scenarios.values())
      console.log(`${id}\t${description}`);
    return;
  }
  assert.equal(positionals.length, 1, "Pass one scenario ID or use --list");
  const scenario = scenarios.get(positionals[0]);
  assert(
    scenario,
    "Unknown Desktop recording scenario. Use --list to see available IDs",
  );
  const outputRoot = values["output-dir"]
    ? resolve(process.env.INIT_CWD || process.cwd(), values["output-dir"])
    : defaultOutputRoot;
  await recordJourney(scenario, outputRoot);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
