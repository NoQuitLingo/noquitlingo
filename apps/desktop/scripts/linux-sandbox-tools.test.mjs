import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  buildDevProfileIdentity,
  createDevAppArmorProfile,
  decodeMountInfoPath,
  evaluateSandboxReadiness,
  findMountForPath,
  inspectExecutable,
  isUsableSuidHelper,
  parseOsRelease,
  escapeAppArmorQuoted,
} from "./linux-sandbox-lib.mjs";
import { evaluateDesktopDevPreflight } from "./desktop-dev-preflight-lib.mjs";
import { verifyLinuxSandboxRuntimeReport } from "./linux-sandbox-runtime-lib.mjs";

const parsedRelease = parseOsRelease(`NAME="Ubuntu"
VERSION_ID="24.04"
EMPTY=
`);
assert.equal(parsedRelease.NAME, "Ubuntu");
assert.equal(parsedRelease.VERSION_ID, "24.04");
assert.equal(parsedRelease.EMPTY, "");

assert.equal(
  decodeMountInfoPath("/path\\040with\\040spaces"),
  "/path with spaces",
);

const mountInfo = `31 20 0:25 / / rw,relatime - ext4 /dev/root rw
32 31 0:26 / /workspace rw,nosuid,nodev - ext4 /dev/data rw,nosuid,nodev
33 32 0:27 / /workspace/nested rw,relatime - tmpfs tmpfs rw
`;
assert.deepEqual(findMountForPath("/workspace/file", mountInfo), {
  mountPoint: "/workspace",
  fileSystem: "ext4",
  source: "/dev/data",
  options: ["nodev", "nosuid", "rw"],
  noSuid: true,
});
assert.equal(
  findMountForPath("/workspace/nested/file", mountInfo)?.mountPoint,
  "/workspace/nested",
);

const sandboxedRendererReport = {
  schemaVersion: 1,
  platform: "linux",
  main: {
    namespaces: { pid: "pid:[100]", user: "user:[100]" },
  },
  renderer: {
    pid: 4242,
    cmdline: ["/opt/LumoraLingo/lumoralingo", "--type=renderer"],
    status: {
      CapEff: "0000000000000000",
      NoNewPrivs: "1",
      Seccomp: "2",
      Seccomp_filters: "1",
    },
    namespaces: { pid: "pid:[200]", user: "user:[200]" },
    uidMap: "0 1000 1",
    gidMap: "0 1000 1",
  },
};
assert.equal(
  verifyLinuxSandboxRuntimeReport(sandboxedRendererReport).rendererPid,
  4242,
);
assert.equal(
  verifyLinuxSandboxRuntimeReport({
    ...sandboxedRendererReport,
    renderer: {
      ...sandboxedRendererReport.renderer,
      namespaces: { pid: "pid:[200]", user: "user:[100]" },
    },
  }).sandboxMode,
  "pid-namespace",
);
assert.throws(
  () =>
    verifyLinuxSandboxRuntimeReport({
      ...sandboxedRendererReport,
      renderer: {
        ...sandboxedRendererReport.renderer,
        cmdline: ["--type=renderer", "--no-sandbox"],
      },
    }),
  /Unsafe Chromium sandbox switch/,
);
assert.throws(
  () =>
    verifyLinuxSandboxRuntimeReport({
      ...sandboxedRendererReport,
      renderer: {
        ...sandboxedRendererReport.renderer,
        status: { ...sandboxedRendererReport.renderer.status, Seccomp: "0" },
      },
    }),
  /seccomp filter mode/,
);

const temporaryRoot = mkdtempSync(join(tmpdir(), "lumoralingo-sandbox-test-"));
const executablePath = join(temporaryRoot, "electron");
writeFileSync(executablePath, "#!/bin/sh\n", { mode: 0o755 });
const inspected = inspectExecutable(executablePath, mountInfo);
assert.equal(inspected.exists, true);
if (process.platform !== "win32") {
  assert.equal(inspected.modeOctal, "0755");
}
assert.equal(isUsableSuidHelper(inspected), false);
assert.equal(
  isUsableSuidHelper({
    exists: true,
    uid: 0,
    setuid: true,
    executable: true,
    mount: { noSuid: false },
  }),
  true,
);

const profileName = buildDevProfileIdentity({
  root: temporaryRoot,
  uid: 1000,
});
const profile = createDevAppArmorProfile({
  profileName,
  electronBinary: `${temporaryRoot}/electron\"quoted`,
  root: temporaryRoot,
});
assert.match(profile, /abi <abi\/4\.0>/);
assert.match(profile, /userns,/);
assert.match(profile, /electron\\"quoted/);
assert.match(profileName, /^lumoralingo-electron-dev-1000-[a-f0-9]{12}$/);
assert.throws(
  () => escapeAppArmorQuoted("unsafe\nprofile"),
  /must not contain/,
);

const desktopPackage = JSON.parse(
  readFileSync(join(import.meta.dirname, "..", "package.json"), "utf8"),
);
for (const scriptName of ["dev", "dev:full", "preview"]) {
  assert.match(
    desktopPackage.scripts[scriptName],
    /desktop:dev:preflight/,
    `${scriptName} must run the secure desktop preflight`,
  );
  assert.doesNotMatch(
    desktopPackage.scripts[scriptName],
    /--no-?sandbox|--noSandbox/,
    `${scriptName} must not disable Chromium's sandbox`,
  );
}
assert.match(
  desktopPackage.scripts["dev:unsafe-linux"],
  /desktop:runtime:ensure/,
);
assert.match(
  desktopPackage.scripts["sandbox:setup:apparmor"],
  /desktop:runtime:ensure/,
);

assert.equal(
  evaluateSandboxReadiness({ platform: "darwin" }).state,
  "not-applicable",
);
assert.equal(
  evaluateSandboxReadiness({
    platform: "linux",
    electron: { exists: true },
    userNamespace: { available: true },
    appArmor: { matchingProfiles: [] },
  }).state,
  "ready-userns",
);
assert.equal(
  evaluateSandboxReadiness({
    platform: "linux",
    electron: { exists: true },
    userNamespace: { available: false },
    appArmor: {
      matchingProfiles: [{ profileName: "test", loaded: true }],
    },
  }).state,
  "ready-apparmor-userns",
);
const unverifiedAppArmorReport = {
  platform: "linux",
  electron: { exists: true },
  userNamespace: { available: false },
  kernel: { appArmorRestrictUnprivilegedUserns: "1" },
  appArmor: {
    enabled: true,
    matchingProfiles: [
      {
        profileName: "lumoralingo-electron-dev-test",
        loaded: null,
      },
    ],
  },
  chromeSandbox: { exists: false },
  chromeDevelSandbox: null,
};
unverifiedAppArmorReport.readiness = evaluateSandboxReadiness(
  unverifiedAppArmorReport,
);
assert.equal(
  unverifiedAppArmorReport.readiness.state,
  "apparmor-profile-unverified",
);
assert.equal(unverifiedAppArmorReport.readiness.ready, false);
assert.equal(unverifiedAppArmorReport.readiness.launchAllowed, true);
const unverifiedPreflight = evaluateDesktopDevPreflight(
  unverifiedAppArmorReport,
);
assert.equal(unverifiedPreflight.allowLaunch, true);
assert.equal(unverifiedPreflight.level, "warning");
assert.match(unverifiedPreflight.messages.join("\n"), /Continuing/);

const blockedAppArmorReport = {
  platform: "linux",
  kernel: { appArmorRestrictUnprivilegedUserns: "1" },
  appArmor: { enabled: true, matchingProfiles: [] },
  readiness: {
    state: "blocked",
    ready: false,
    launchAllowed: false,
    reason: "No secure sandbox path is available.",
  },
};
const blockedPreflight = evaluateDesktopDevPreflight(blockedAppArmorReport);
assert.equal(blockedPreflight.allowLaunch, false);
assert.match(blockedPreflight.messages.join("\n"), /sandbox:setup:apparmor/);
assert.doesNotMatch(blockedPreflight.messages.join("\n"), /--no-sandbox/);
assert.equal(
  evaluateSandboxReadiness({
    platform: "linux",
    electron: { exists: true },
    userNamespace: { available: false },
    appArmor: { matchingProfiles: [] },
    chromeSandbox: { exists: false },
    chromeDevelSandbox: null,
  }).launchAllowed,
  false,
);

if (process.platform === "linux") {
  const appArmorPrint = spawnSync(
    process.execPath,
    [
      join(import.meta.dirname, "linux-sandbox-apparmor.mjs"),
      "setup",
      "--print",
      "--electron-bin",
      executablePath,
    ],
    { encoding: "utf8" },
  );
  assert.equal(appArmorPrint.status, 0, appArmorPrint.stderr);
  assert.match(appArmorPrint.stdout, /Generated profile/);
  assert.match(appArmorPrint.stdout, /userns,/);
  assert.doesNotMatch(appArmorPrint.stdout, /sudo install/);

  const unsafePrint = spawnSync(
    process.execPath,
    [join(import.meta.dirname, "linux-unsafe-dev.mjs"), "--print"],
    { encoding: "utf8" },
  );
  assert.equal(unsafePrint.status, 0, unsafePrint.stderr);
  assert.match(unsafePrint.stderr, /Chromium OS sandbox is disabled/);
  assert.match(unsafePrint.stdout, /electron-vite dev --noSandbox/);
}

rmSync(temporaryRoot, { recursive: true, force: true });

console.log("Desktop Linux sandbox tooling tests passed.");
