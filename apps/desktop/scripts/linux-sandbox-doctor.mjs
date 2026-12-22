#!/usr/bin/env node

import { collectSandboxReport } from "./linux-sandbox-lib.mjs";

function parseArgs(argv) {
  const options = { json: false, electronBinary: undefined };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--json") {
      options.json = true;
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

function formatExecutable(info) {
  if (!info) {
    return "not configured";
  }
  if (!info.exists) {
    return `${info.path || "unknown"} (missing)`;
  }
  const mount = info.mount
    ? `; mount=${info.mount.mountPoint} (${info.mount.noSuid ? "nosuid" : "suid allowed"})`
    : "";
  return `${info.realPath}; uid=${info.uid}; gid=${info.gid}; mode=${info.modeOctal}${mount}`;
}

function printHumanReport(report) {
  const release =
    report.osRelease?.PRETTY_NAME || report.osRelease?.NAME || "unknown";
  console.log("NoQuitLingo Electron Linux Sandbox Doctor");
  console.log(`Platform: ${report.platform}`);
  console.log(`OS: ${release}`);

  if (report.platform !== "linux") {
    console.log("Result: not applicable; Linux sandbox setup is not required.");
    return;
  }

  console.log(`Electron: ${formatExecutable(report.electron)}`);
  console.log(`chrome-sandbox: ${formatExecutable(report.chromeSandbox)}`);
  console.log(
    `CHROME_DEVEL_SANDBOX: ${formatExecutable(report.chromeDevelSandbox)}`,
  );
  console.log(
    `Kernel userns clone: ${report.kernel.unprivilegedUsernsClone ?? "unknown"}`,
  );
  console.log(
    `AppArmor restrict unprivileged userns: ${
      report.kernel.appArmorRestrictUnprivilegedUserns ?? "unknown"
    }`,
  );
  console.log(`AppArmor enabled: ${report.appArmor.enabled ? "yes" : "no"}`);
  console.log(
    `Unprivileged user namespace probe: ${
      report.userNamespace.available ? "passed" : "failed"
    }`,
  );
  if (report.userNamespace.stderr) {
    console.log(`User namespace probe detail: ${report.userNamespace.stderr}`);
  }

  if (report.appArmor.matchingProfiles.length === 0) {
    console.log("Matching AppArmor profile: none");
  } else {
    for (const profile of report.appArmor.matchingProfiles) {
      const loaded =
        profile.loaded == null
          ? "load state unknown"
          : profile.loaded
            ? "loaded"
            : "not loaded";
      console.log(`Matching AppArmor profile: ${profile.path} (${loaded})`);
    }
  }

  console.log(`Result: ${report.readiness.state}`);
  console.log(`Reason: ${report.readiness.reason}`);

  if (report.readiness.state === "apparmor-profile-unverified") {
    const profile = report.appArmor.matchingProfiles.find(
      (candidate) => candidate.loaded == null,
    );
    console.log(
      "The matching profile is installed, but unprivileged AppArmor status access is unavailable.",
    );
    if (profile) {
      console.log(
        `Privileged verification: sudo apparmor_status | grep -F '${profile.profileName}'`,
      );
    }
    console.log(
      "The normal desktop launch may continue; a successful sandboxed Electron launch is runtime evidence.",
    );
  } else if (!report.readiness.launchAllowed) {
    if (
      report.appArmor.enabled &&
      report.kernel.appArmorRestrictUnprivilegedUserns === "1"
    ) {
      console.log(
        "Recommended secure setup: pnpm --filter @noquitlingo/desktop sandbox:setup:apparmor",
      );
    }
    console.log(
      "Explicit unsafe development fallback: pnpm --filter @noquitlingo/desktop dev:unsafe-linux",
    );
    console.log(
      "Never use the unsafe fallback for packaged or production builds.",
    );
  }
}

function printHelp() {
  console.log(`Usage: node scripts/linux-sandbox-doctor.mjs [options]

Options:
  --json                 Print a machine-readable report.
  --electron-bin <path>  Inspect a specific Electron binary.
  -h, --help             Show this help.

This command is read-only. It never invokes sudo or modifies AppArmor/sysctl.`);
}

try {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    printHelp();
    process.exit(0);
  }
  const report = collectSandboxReport({
    electronBinary: options.electronBinary,
  });
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    printHumanReport(report);
  }
  process.exitCode = report.readiness.launchAllowed ? 0 : 1;
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
