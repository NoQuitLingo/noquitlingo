import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import {
  ensureElectronRuntime,
  getElectronPlatformPath,
  inspectElectronRuntime,
} from "./electron-runtime-lib.mjs";

const temporaryRoot = mkdtempSync(
  join(tmpdir(), "lumoralingo-electron-runtime-"),
);

function createPackageRoot(name, version = "43.1.0") {
  const packageRoot = join(temporaryRoot, name);
  mkdirSync(packageRoot, { recursive: true });
  writeFileSync(
    join(packageRoot, "package.json"),
    JSON.stringify({ name: "electron", version }),
  );
  writeFileSync(join(packageRoot, "install.js"), "#!/usr/bin/env node\n");
  return packageRoot;
}

function writeRuntime(
  packageRoot,
  { platform = "linux", version = "43.1.0" } = {},
) {
  const platformPath = getElectronPlatformPath(platform);
  const executablePath = join(packageRoot, "dist", platformPath);
  mkdirSync(dirname(executablePath), { recursive: true });
  writeFileSync(join(packageRoot, "path.txt"), platformPath);
  writeFileSync(join(packageRoot, "dist", "version"), `v${version}\n`);
  writeFileSync(executablePath, "runtime", { mode: 0o755 });
  return executablePath;
}

try {
  assert.equal(getElectronPlatformPath("linux"), "electron");
  assert.equal(getElectronPlatformPath("win32"), "electron.exe");
  assert.equal(
    getElectronPlatformPath("darwin"),
    "Electron.app/Contents/MacOS/Electron",
  );
  assert.throws(() => getElectronPlatformPath("unsupported"), /not available/);

  const readyRoot = createPackageRoot("ready");
  const readyExecutable = writeRuntime(readyRoot);
  let readyInstallCalls = 0;
  const ready = ensureElectronRuntime({
    packageRoot: readyRoot,
    platform: "linux",
    install: () => {
      readyInstallCalls += 1;
      return { status: 0 };
    },
    log: () => {},
  });
  assert.equal(ready.ready, true);
  assert.equal(ready.installed, false);
  assert.equal(ready.executablePath, readyExecutable);
  assert.equal(readyInstallCalls, 0);

  const missingRoot = createPackageRoot("missing");
  const messages = [];
  const repaired = ensureElectronRuntime({
    packageRoot: missingRoot,
    platform: "linux",
    install: ({ packageRoot }) => {
      writeRuntime(packageRoot);
      return { status: 0 };
    },
    log: (message) => messages.push(message),
  });
  assert.equal(repaired.ready, true);
  assert.equal(repaired.installed, true);
  assert.match(messages.join("\n"), /missing or incomplete/);
  assert.match(messages.join("\n"), /Electron runtime ready/);

  const mismatchedRoot = createPackageRoot("mismatched");
  writeRuntime(mismatchedRoot, { version: "41.0.0" });
  const mismatched = inspectElectronRuntime({
    packageRoot: mismatchedRoot,
    platform: "linux",
  });
  assert.equal(mismatched.ready, false);
  assert.match(mismatched.reasons.join("\n"), /41\.0\.0, expected 43\.1\.0/);

  const failedRoot = createPackageRoot("failed");
  assert.throws(
    () =>
      ensureElectronRuntime({
        packageRoot: failedRoot,
        platform: "linux",
        install: () => ({ status: 1 }),
        log: () => {},
      }),
    /runtime installation failed.*ELECTRON_MIRROR/s,
  );

  const incompleteRoot = createPackageRoot("incomplete");
  assert.throws(
    () =>
      ensureElectronRuntime({
        packageRoot: incompleteRoot,
        platform: "linux",
        install: () => ({ status: 0 }),
        log: () => {},
      }),
    /installer completed but the runtime is still incomplete/,
  );

  const overrideRoot = createPackageRoot("override");
  const overrideExecutable = join(overrideRoot, "custom-electron");
  writeFileSync(overrideExecutable, "runtime", { mode: 0o755 });
  const override = inspectElectronRuntime({
    packageRoot: overrideRoot,
    platform: "linux",
    environment: { ELECTRON_EXEC_PATH: overrideExecutable },
  });
  assert.equal(override.ready, true);
  assert.equal(override.source, "override");

  assert.throws(
    () =>
      ensureElectronRuntime({
        packageRoot: overrideRoot,
        platform: "linux",
        environment: {
          ELECTRON_EXEC_PATH: join(overrideRoot, "missing-override"),
        },
        log: () => {},
      }),
    /ELECTRON_EXEC_PATH does not exist/,
  );
} finally {
  rmSync(temporaryRoot, { recursive: true, force: true });
}

console.log("Desktop Electron runtime bootstrap tests passed.");
