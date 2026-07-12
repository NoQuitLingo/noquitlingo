import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
import { verifyLinuxSandboxRuntimeReport } from "./linux-sandbox-runtime-lib.mjs";

const parsedRelease = parseOsRelease(`NAME="Ubuntu"
VERSION_ID="24.04"
EMPTY=
`);
assert.equal(parsedRelease.NAME, "Ubuntu");
assert.equal(parsedRelease.VERSION_ID, "24.04");
assert.equal(parsedRelease.EMPTY, "");

assert.equal(decodeMountInfoPath("/path\\040with\\040spaces"), "/path with spaces");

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
assert.equal(inspected.modeOctal, "0755");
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
assert.throws(() => escapeAppArmorQuoted("unsafe\nprofile"), /must not contain/);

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
assert.equal(
  evaluateSandboxReadiness({
    platform: "linux",
    electron: { exists: true },
    userNamespace: { available: false },
    appArmor: { matchingProfiles: [] },
    chromeSandbox: { exists: false },
    chromeDevelSandbox: null,
  }).state,
  "blocked",
);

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
if (process.platform === "linux") {
  assert.equal(unsafePrint.status, 0, unsafePrint.stderr);
  assert.match(unsafePrint.stderr, /Chromium OS sandbox is disabled/);
  assert.match(unsafePrint.stdout, /electron-vite dev --noSandbox/);
}

rmSync(temporaryRoot, { recursive: true, force: true });

console.log("Desktop Linux sandbox tooling tests passed.");
