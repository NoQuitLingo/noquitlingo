#!/usr/bin/env node

import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
} from "node:fs";
import http from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { collectSandboxReport } from "./linux-sandbox-lib.mjs";
import { verifyLinuxSandboxRuntimeReport } from "./linux-sandbox-runtime-lib.mjs";
import { resolveDebPath } from "./verify-linux-package.mjs";

const REPORT_FILE_NAME = "linux-sandbox-runtime-report.json";
const LOG_LIMIT = 256 * 1024;

function parseArguments(argv) {
  const options = {
    allowBlockedHost: false,
    debPath: null,
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--allow-blocked-host") {
      options.allowBlockedHost = true;
    } else if (argument === "--require") {
      options.allowBlockedHost = false;
    } else if (argument === "--deb") {
      options.debPath = argv[index + 1];
      assert(options.debPath, "--deb requires a path");
      index += 1;
    } else if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else {
      throw new Error(`Unknown argument: ${argument}`);
    }
  }
  return options;
}

function printHelp() {
  console.log(`Usage: node scripts/verify-linux-sandbox-runtime.mjs [options]

Options:
  --require                Fail when the host cannot start sandboxed Chromium
  --allow-blocked-host     Skip only the positive launch when doctor reports blocked
  --deb <path>             Test a specific .deb (defaults to the newest release)
  -h, --help               Show this help`);
}

function appendLog(current, chunk) {
  const combined = current + chunk.toString();
  return combined.length > LOG_LIMIT ? combined.slice(-LOG_LIMIT) : combined;
}

function runCommand(command, args) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    shell: false,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed: ${String(result.stderr || "").trim()}`,
    );
  }
}

function startFixtureServer() {
  const server = http.createServer((_request, response) => {
    response.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    response.end(
      "<!doctype html><title>Sandbox Runtime</title><h1>sandbox-runtime-ready</h1>",
    );
  });
  return new Promise((resolveServer, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      assert(
        typeof address === "object" && address,
        "Fixture port is unavailable",
      );
      resolveServer({
        server,
        url: `http://127.0.0.1:${address.port}`,
      });
    });
  });
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise((resolveWait) => {
    const onExit = () => {
      clearTimeout(timer);
      resolveWait(true);
    };
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolveWait(false);
    }, timeoutMs);
    child.once("exit", onExit);
  });
}

async function stopProcessTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  if (await waitForExit(child, 5_000)) return;
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
  await waitForExit(child, 5_000);
}

async function waitForReport(reportPath, child, getSpawnError) {
  const deadline = Date.now() + 30_000;
  let lastParseError = null;
  while (Date.now() < deadline) {
    if (existsSync(reportPath)) {
      try {
        return JSON.parse(readFileSync(reportPath, "utf8"));
      } catch (error) {
        lastParseError = error;
      }
    }
    const spawnError = getSpawnError();
    if (spawnError) throw spawnError;
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `Electron exited before writing the report ` +
          `(code=${child.exitCode}, signal=${child.signalCode})`,
      );
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 100));
  }
  throw new Error(
    `Timed out waiting for ${reportPath}` +
      (lastParseError ? `: ${lastParseError.message}` : ""),
  );
}

async function runElectronCase({
  executable,
  fixtureUrl,
  userDataDir,
  noSandbox,
}) {
  mkdirSync(userDataDir, { recursive: true });
  const reportPath = join(userDataDir, REPORT_FILE_NAME);
  let stdout = "";
  let stderr = "";
  let spawnError = null;
  const args = [
    "--disable-gpu",
    "--disable-gpu-compositing",
    "--disable-software-rasterizer",
    "--disable-dev-shm-usage",
    `--user-data-dir=${userDataDir}`,
  ];
  if (noSandbox) args.unshift("--no-sandbox");

  const child = spawn(executable, args, {
    cwd: userDataDir,
    detached: true,
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
    env: {
      ...process.env,
      NOQUITLINGO_DESKTOP_LINUX_SANDBOX_TEST: "true",
      NOQUITLINGO_DESKTOP_WEB_URL: fixtureUrl,
      NOQUITLINGO_DESKTOP_BACKEND_MODE: "off",
      NOQUITLINGO_DESKTOP_DICTIONARY_MODE: "off",
      NOQUITLINGO_DESKTOP_AUTO_UPDATE: "false",
      NOQUITLINGO_DESKTOP_TRAY: "false",
      NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
      NOQUITLINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
      NOQUITLINGO_DESKTOP_SMOKE_TEST_EXIT_AFTER_LOAD_MS: "1500",
      NOQUITLINGO_DESKTOP_APP_DATA_DIR: userDataDir,
      NOQUITLINGO_DESKTOP_USER_DATA_DIR: userDataDir,
    },
  });
  child.stdout?.on("data", (chunk) => {
    stdout = appendLog(stdout, chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr = appendLog(stderr, chunk);
  });
  child.once("error", (error) => {
    spawnError = error;
  });

  try {
    return await waitForReport(reportPath, child, () => spawnError);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${reason}\n--- Electron stdout ---\n${stdout.trim()}\n` +
        `--- Electron stderr ---\n${stderr.trim()}`,
    );
  } finally {
    await stopProcessTree(child);
  }
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  if (process.platform !== "linux") {
    console.log("Linux sandbox runtime test skipped: non-Linux host.");
    return;
  }

  const testRoot = mkdtempSync(join(tmpdir(), "noquitlingo-sandbox-runtime-"));
  const packageRoot = join(testRoot, "package");
  const debPath = resolveDebPath(options.debPath);
  runCommand("dpkg-deb", ["--extract", debPath, packageRoot]);
  const executable = join(packageRoot, "opt", "NoQuitLingo", "noquitlingo");
  assert(
    existsSync(executable),
    `Packaged executable is missing: ${executable}`,
  );
  const doctor = collectSandboxReport({ electronBinary: executable });
  const fixture = await startFixtureServer();

  try {
    const unsafeUserData = join(testRoot, "unsafe-user-data");
    const unsafeReport = await runElectronCase({
      executable,
      fixtureUrl: fixture.url,
      userDataDir: unsafeUserData,
      noSandbox: true,
    });
    let unsafeRejected = false;
    try {
      verifyLinuxSandboxRuntimeReport(unsafeReport);
    } catch (error) {
      assert.match(
        error instanceof Error ? error.message : String(error),
        /Unsafe Chromium sandbox switch|NoNewPrivs|namespace|Seccomp/,
      );
      unsafeRejected = true;
    }
    assert(
      unsafeRejected,
      `--no-sandbox negative control must be rejected: ${JSON.stringify(unsafeReport)}`,
    );
    console.log("Linux sandbox negative control rejected as expected.");

    const secureUserData = join(testRoot, "secure-user-data");
    let secureReport;
    try {
      secureReport = await runElectronCase({
        executable,
        fixtureUrl: fixture.url,
        userDataDir: secureUserData,
        noSandbox: false,
      });
    } catch (error) {
      if (options.allowBlockedHost && !doctor.readiness.ready) {
        console.log(
          `Linux sandbox positive control skipped: ${doctor.readiness.reason}`,
        );
        console.log(
          "Run sandbox:setup:apparmor or execute this test in the Ubuntu 22.04 release CI baseline.",
        );
        return;
      }
      throw error;
    }

    const verified = verifyLinuxSandboxRuntimeReport(secureReport);
    console.log(
      `Linux sandbox runtime verified: renderer=${verified.rendererPid} ` +
        `seccomp=${verified.seccomp} filters=${verified.seccompFilters}`,
    );
  } finally {
    await new Promise((resolveClose) => fixture.server.close(resolveClose));
    rmSync(testRoot, { recursive: true, force: true });
  }
}

main().catch((error) => {
  console.error(
    error instanceof Error ? error.stack || error.message : String(error),
  );
  process.exitCode = 1;
});
