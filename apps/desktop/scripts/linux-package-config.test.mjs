import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  buildElectronBuilderArgs,
  normalizeElectronDownloadCache,
  normalizeMaintainer,
} from "./build-linux-package.mjs";

const require = createRequire(import.meta.url);
const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopRoot = join(scriptDir, "..");
const packageJson = JSON.parse(
  readFileSync(join(desktopRoot, "package.json"), "utf8"),
);
const builderConfig = readFileSync(
  join(desktopRoot, "electron-builder.yml"),
  "utf8",
);
const mainSource = readFileSync(
  join(desktopRoot, "src", "main", "index.ts"),
  "utf8",
);
const backendSidecarEntry = readFileSync(
  join(desktopRoot, "..", "..", "scripts", "desktop_sidecar_backend.py"),
  "utf8",
);
const dictionarySidecarEntry = readFileSync(
  join(desktopRoot, "..", "..", "scripts", "desktop_sidecar_dictionary.py"),
  "utf8",
);
const sidecarBuildScript = readFileSync(
  join(desktopRoot, "scripts", "build-sidecar-backend.mjs"),
  "utf8",
);
const packageBuildScript = readFileSync(
  join(desktopRoot, "scripts", "build-linux-package.mjs"),
  "utf8",
);
const buildWorkflow = readFileSync(
  join(desktopRoot, "..", "..", ".github", "workflows", "desktop-build.yml"),
  "utf8",
);
const releaseWorkflow = readFileSync(
  join(desktopRoot, "..", "..", ".github", "workflows", "desktop-release.yml"),
  "utf8",
);
assert.match(
  packageJson.devDependencies.electron,
  /^\d+\.\d+\.\d+$/,
  "Electron must remain exactly pinned",
);
assert.equal(
  require("electron/package.json").version,
  packageJson.devDependencies.electron,
);
assert.equal(
  require("electron-builder/package.json").version,
  packageJson.devDependencies["electron-builder"],
);
assert.equal(packageJson.license, "AGPL-3.0-only");
assert.equal(packageJson.desktopName, "lumoralingo");
assert.equal(packageJson.homepage, "https://github.com/AHGGG/lumoralingo");
assert.equal(
  builderConfig.match(/^electronVersion: (\S+)$/m)?.[1],
  packageJson.devDependencies.electron,
  "Packaging and runtime must use the same Electron version",
);
assert.match(builderConfig, /^linux:\n(?: {2}.*\n)* {2}target:\n {4}- deb$/m);
assert.match(builderConfig, /^ {2}executableName: lumoralingo$/m);
assert.match(builderConfig, /^ {2}syncDesktopName: true$/m);
assert.doesNotMatch(builderConfig, /^deb:|afterInstall:|appArmorProfile:/m);
assert.doesNotMatch(builderConfig, /--no-sandbox|AppImage/);
assert.match(backendSidecarEntry, /from app\.main import app as backend_app/);
assert.match(backendSidecarEntry, /uvicorn\.run\(\s*backend_app,/);
assert.doesNotMatch(backendSidecarEntry, /uvicorn\.run\(\s*["']app\.main:app/);
assert.match(
  dictionarySidecarEntry,
  /from dictionary_service\.main import app as _dictionary_app/,
);
assert.match(dictionarySidecarEntry, /uvicorn\.run\(\s*_dictionary_app,/);
assert.match(sidecarBuildScript, /"--paths",\s*repoRoot/);
assert.match(sidecarBuildScript, /"passlib\.handlers\.bcrypt"/);
assert.match(sidecarBuildScript, /"app", "prompts\.yaml"/);
assert.match(packageBuildScript, /verify-linux-package\.mjs/);
assert.match(packageBuildScript, /"--runtime"/);
assert.equal(
  packageJson.scripts["verify:linux-package"],
  "node scripts/verify-linux-package.mjs --runtime",
);
for (const workflow of [buildWorkflow, releaseWorkflow]) {
  assert.match(workflow, /runs-on: ubuntu-22\.04/);
  assert.match(workflow, /LUMORALINGO_DESKTOP_LINUX_MAINTAINER/);
  assert.match(workflow, /test:linux-sandbox-runtime:required/);
  assert.match(workflow, /apps\/desktop\/release\/\*\.deb\.sha256/);
  assert.doesNotMatch(workflow, /AppImage|--no-sandbox/);
}

const enableSandboxIndex = mainSource.indexOf("app.enableSandbox()");
const whenReadyIndex = mainSource.indexOf("app.whenReady()");
assert(enableSandboxIndex >= 0, "app.enableSandbox() must be called");
assert(
  whenReadyIndex < 0 || enableSandboxIndex < whenReadyIndex,
  "app.enableSandbox() must run before app.whenReady()",
);

assert.equal(
  normalizeMaintainer("  LumoraLingo Team <maintainer@example.com>  "),
  "LumoraLingo Team <maintainer@example.com>",
);
assert.throws(() => normalizeMaintainer(""), /is required/);
assert.throws(
  () => normalizeMaintainer("missing-email"),
  /must use the format/,
);
assert.throws(
  () => normalizeMaintainer("Team <maintainer@example.com>\nInjected"),
  /single line/,
);
assert.equal(normalizeElectronDownloadCache(""), null);
assert.equal(
  normalizeElectronDownloadCache(" /tmp/electron-cache "),
  "/tmp/electron-cache",
);
assert.throws(
  () => normalizeElectronDownloadCache("relative/cache"),
  /absolute path/,
);
assert.deepEqual(
  buildElectronBuilderArgs("LumoraLingo Team <maintainer@example.com>"),
  [
    "--linux",
    "deb",
    "--config.linux.maintainer=LumoraLingo Team <maintainer@example.com>",
  ],
);
assert.deepEqual(
  buildElectronBuilderArgs(
    "LumoraLingo Team <maintainer@example.com>",
    "/tmp/electron-cache",
  ),
  [
    "--linux",
    "deb",
    "--config.linux.maintainer=LumoraLingo Team <maintainer@example.com>",
    "--config.electronDownload.cache=/tmp/electron-cache",
  ],
);

const builderPackageRoot = dirname(
  require.resolve("app-builder-lib/package.json", { paths: [desktopRoot] }),
);
const afterInstall = readFileSync(
  join(builderPackageRoot, "templates", "linux", "after-install.tpl"),
  "utf8",
);
const afterRemove = readFileSync(
  join(builderPackageRoot, "templates", "linux", "after-remove.tpl"),
  "utf8",
);
const appArmorProfile = readFileSync(
  join(builderPackageRoot, "templates", "linux", "apparmor-profile.tpl"),
  "utf8",
);
assert.match(afterInstall, /APPARMOR_PROFILE_TARGET/);
assert.match(afterInstall, /unshare --user true/);
assert.match(afterInstall, /chmod 4755 .*chrome-sandbox/);
assert.match(afterInstall, /chmod 0755 .*chrome-sandbox/);
assert.match(afterInstall, /apparmor_parser --replace/);
assert.match(afterRemove, /apparmor_parser --remove/);
assert.match(appArmorProfile, /\buserns\s*,/);

if (process.platform === "linux") {
  const printResult = spawnSync(
    process.execPath,
    [join(scriptDir, "build-linux-package.mjs"), "--print"],
    {
      encoding: "utf8",
      env: {
        ...process.env,
        LUMORALINGO_DESKTOP_LINUX_MAINTAINER:
          "LumoraLingo Team <maintainer@example.com>",
        LUMORALINGO_ELECTRON_DOWNLOAD_CACHE: "/tmp/electron-cache",
      },
    },
  );
  assert.equal(printResult.status, 0, printResult.stderr);
  assert.match(printResult.stdout, /electron-builder --linux deb/);
  assert.match(printResult.stdout, /--config\.linux\.maintainer=/);
  assert.match(
    printResult.stdout,
    /--config\.electronDownload\.cache=\/tmp\/electron-cache/,
  );
}

console.log("Desktop Linux package configuration tests passed.");
