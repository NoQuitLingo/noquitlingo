#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline/promises";
import { stdin as input, stdout as output } from "node:process";
import {
  buildDevProfileIdentity,
  collectSandboxReport,
  createDevAppArmorProfile,
  resolveElectronPaths,
  workspaceRoot,
} from "./linux-sandbox-lib.mjs";

function parseArgs(argv) {
  const action = argv[0];
  const options = {
    action,
    yes: false,
    force: false,
    print: false,
    electronBinary: undefined,
  };
  for (let index = 1; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--yes") {
      options.yes = true;
    } else if (argument === "--force") {
      options.force = true;
    } else if (argument === "--print") {
      options.print = true;
    } else if (argument === "--electron-bin") {
      options.electronBinary = argv[index + 1];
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
  console.log(`Usage:
  node scripts/linux-sandbox-apparmor.mjs setup [options]
  node scripts/linux-sandbox-apparmor.mjs remove [options]

Options:
  --yes                  Skip the interactive confirmation.
  --force                Continue even if doctor reports setup is unnecessary.
  --print                Print the generated profile/target without using sudo.
  --electron-bin <path>  Configure a specific Electron binary.
  -h, --help             Show this help.

The setup/remove actions use sudo only after this command is explicitly invoked.`);
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    stdio: options.inherit ? "inherit" : "pipe",
    timeout: options.timeout ?? 15_000,
    maxBuffer: options.maxBuffer ?? 8 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) {
    const detail =
      result.error?.message ||
      String(result.stderr || result.stdout || `exit ${result.status}`).trim();
    throw new Error(`${command} ${args.join(" ")} failed: ${detail}`);
  }
  return result;
}

function verifyLoadedProfile(profileName) {
  const result = run("sudo", ["apparmor_status"], { timeout: 120_000 });
  const output = `${result.stdout || ""}\n${result.stderr || ""}`;
  if (!output.includes(profileName)) {
    throw new Error(
      `AppArmor accepted the profile, but ${profileName} was not found in the kernel profile set.`,
    );
  }
}

async function confirm(question, assumeYes) {
  if (assumeYes) {
    return true;
  }
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new Error(
      "Interactive confirmation is unavailable; re-run with --yes.",
    );
  }
  const readline = createInterface({ input, output });
  try {
    const answer = (await readline.question(`${question} [y/N] `))
      .trim()
      .toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    readline.close();
  }
}

function getProfilePlan(electronBinary) {
  const paths = resolveElectronPaths(electronBinary);
  if (!existsSync(paths.binary)) {
    throw new Error(`Electron binary does not exist: ${paths.binary}`);
  }
  const uid =
    typeof process.getuid === "function" ? process.getuid() : undefined;
  const profileName = buildDevProfileIdentity({ root: workspaceRoot, uid });
  const destination = `/etc/apparmor.d/${profileName}`;
  const content = createDevAppArmorProfile({
    profileName,
    electronBinary: paths.binary,
    root: workspaceRoot,
  });
  return { paths, profileName, destination, content };
}

async function setup(options) {
  if (process.platform !== "linux") {
    throw new Error("AppArmor setup is only supported on Linux.");
  }

  const plan = getProfilePlan(options.electronBinary);
  const report = collectSandboxReport({ electronBinary: plan.paths.binary });

  console.log(`Electron binary: ${plan.paths.binary}`);
  console.log(`AppArmor target: ${plan.destination}`);
  console.log("\nGenerated profile:\n");
  console.log(plan.content);

  if (options.print) {
    return;
  }
  if (!report.appArmor.enabled) {
    throw new Error("AppArmor is not enabled; no profile was installed.");
  }
  if (report.readiness.ready && !options.force) {
    console.log(
      `Secure sandbox path already available: ${report.readiness.reason}`,
    );
    console.log(
      "No AppArmor changes were made. Use --force only when intentional.",
    );
    return;
  }

  const temporaryRoot = mkdtempSync(join(tmpdir(), "noquitlingo-apparmor-"));
  const temporaryProfile = join(temporaryRoot, plan.profileName);
  try {
    writeFileSync(temporaryProfile, plan.content, { mode: 0o600 });
    run("apparmor_parser", ["--skip-kernel-load", "--debug", temporaryProfile]);

    const approved = await confirm(
      `Install and load ${plan.destination} with sudo?`,
      options.yes,
    );
    if (!approved) {
      console.log("Cancelled; no AppArmor changes were made.");
      return;
    }

    run(
      "sudo",
      [
        "install",
        "-o",
        "root",
        "-g",
        "root",
        "-m",
        "0644",
        temporaryProfile,
        plan.destination,
      ],
      { inherit: true, timeout: 120_000 },
    );
    run(
      "sudo",
      [
        "apparmor_parser",
        "--replace",
        "--write-cache",
        "--skip-read-cache",
        plan.destination,
      ],
      { inherit: true, timeout: 120_000 },
    );
    verifyLoadedProfile(plan.profileName);
    console.log("AppArmor profile installed; kernel load verified.");
    console.log(
      "Run `pnpm --filter @noquitlingo/desktop dev` to start the sandboxed app.",
    );
    console.log(
      "The unprivileged doctor may report the load state as unverified when Ubuntu hides the kernel profile set.",
    );
  } finally {
    rmSync(temporaryRoot, { recursive: true, force: true });
  }
}

async function remove(options) {
  if (process.platform !== "linux") {
    throw new Error("AppArmor removal is only supported on Linux.");
  }
  const plan = getProfilePlan(options.electronBinary);
  console.log(`AppArmor target: ${plan.destination}`);
  if (options.print) {
    return;
  }
  if (!existsSync(plan.destination)) {
    console.log("Profile is not installed; no changes were made.");
    return;
  }

  const approved = await confirm(
    `Unload and remove ${plan.destination} with sudo?`,
    options.yes,
  );
  if (!approved) {
    console.log("Cancelled; no AppArmor changes were made.");
    return;
  }

  const unload = spawnSync(
    "sudo",
    ["apparmor_parser", "--remove", plan.destination],
    { stdio: "inherit", timeout: 120_000 },
  );
  if (unload.error) {
    throw unload.error;
  }
  run("sudo", ["rm", "-f", plan.destination], {
    inherit: true,
    timeout: 120_000,
  });
  console.log("AppArmor profile removed.");
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options.help || !["setup", "remove"].includes(options.action)) {
    printHelp();
    process.exitCode = options.help ? 0 : 1;
  } else if (options.action === "setup") {
    await setup(options);
  } else {
    await remove(options);
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
