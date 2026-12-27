import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopRoot = resolve(scriptDir, "..");
const workspaceRoot = resolve(desktopRoot, "../..");

export function getElectronPlatformPath(platform = process.platform) {
  switch (platform) {
    case "darwin":
    case "mas":
      return "Electron.app/Contents/MacOS/Electron";
    case "freebsd":
    case "openbsd":
    case "linux":
      return "electron";
    case "win32":
      return "electron.exe";
    default:
      throw new Error(
        `Electron builds are not available on platform: ${platform}`,
      );
  }
}

export function getElectronTestSandboxArgs(platform = process.platform) {
  // Linux fixture hosts may need this test-only escape hatch. Keep Chromium's
  // sandbox enabled on Windows and macOS, where the switch is unnecessary.
  return platform === "linux" ? ["--no-sandbox"] : [];
}

export function resolveElectronPackageRoot() {
  return dirname(
    require.resolve("electron/package.json", {
      paths: [desktopRoot, workspaceRoot],
    }),
  );
}

function readTrimmed(pathname) {
  try {
    return readFileSync(pathname, "utf8").trim();
  } catch {
    return null;
  }
}

function readPackageJson(packageRoot) {
  const packageJsonPath = join(packageRoot, "package.json");
  try {
    const packageJson = JSON.parse(readFileSync(packageJsonPath, "utf8"));
    if (packageJson == null || typeof packageJson !== "object") {
      throw new Error("package metadata must be an object");
    }
    return { packageJson, packageJsonPath };
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to read ${packageJsonPath}: ${detail}`);
  }
}

function readPackageVersion(packageRoot) {
  const { packageJson, packageJsonPath } = readPackageJson(packageRoot);
  try {
    if (
      typeof packageJson.version !== "string" ||
      !packageJson.version.trim()
    ) {
      throw new Error("package version is missing");
    }
    return packageJson.version.trim();
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Unable to read ${packageJsonPath}: ${detail}`);
  }
}

export function resolveElectronInstallerPath(
  packageRoot = resolveElectronPackageRoot(),
) {
  const { packageJson, packageJsonPath } = readPackageJson(packageRoot);
  const installerTarget = packageJson.bin?.["install-electron"];
  if (typeof installerTarget !== "string" || !installerTarget.trim()) {
    throw new Error(
      `Electron package does not expose the documented install-electron bin: ${packageJsonPath}`,
    );
  }

  const installerPath = resolve(packageRoot, installerTarget);
  const relativeInstallerPath = relative(packageRoot, installerPath);
  if (
    !relativeInstallerPath ||
    relativeInstallerPath === ".." ||
    relativeInstallerPath.startsWith(`..${sep}`) ||
    isAbsolute(relativeInstallerPath)
  ) {
    throw new Error(
      `Electron install-electron bin points outside its package: ${installerTarget}`,
    );
  }
  if (!existsSync(installerPath)) {
    throw new Error(`Electron installer is missing: ${installerPath}`);
  }
  return installerPath;
}

export function inspectElectronRuntime({
  packageRoot = resolveElectronPackageRoot(),
  platform = process.platform,
  environment = process.env,
} = {}) {
  const packageVersion = readPackageVersion(packageRoot);
  const overridePath = environment.ELECTRON_EXEC_PATH
    ? resolve(environment.ELECTRON_EXEC_PATH)
    : null;

  if (overridePath) {
    const ready = existsSync(overridePath);
    return {
      ready,
      source: "override",
      packageRoot,
      packageVersion,
      expectedPlatformPath: null,
      pathFile: null,
      distVersionFile: null,
      executablePath: overridePath,
      reasons: ready
        ? []
        : [`ELECTRON_EXEC_PATH does not exist: ${overridePath}`],
    };
  }

  const expectedPlatformPath = getElectronPlatformPath(platform);
  const pathFile = join(packageRoot, "path.txt");
  const distVersionFile = join(packageRoot, "dist", "version");
  const executablePath = join(packageRoot, "dist", expectedPlatformPath);
  const installedPlatformPath = readTrimmed(pathFile);
  const installedVersion = readTrimmed(distVersionFile)?.replace(/^v/, "");
  const reasons = [];

  if (installedPlatformPath == null) {
    reasons.push(`missing ${pathFile}`);
  } else if (installedPlatformPath !== expectedPlatformPath) {
    reasons.push(
      `${pathFile} points to ${installedPlatformPath}, expected ${expectedPlatformPath}`,
    );
  }

  if (installedVersion == null) {
    reasons.push(`missing ${distVersionFile}`);
  } else if (installedVersion !== packageVersion) {
    reasons.push(
      `${distVersionFile} contains ${installedVersion}, expected ${packageVersion}`,
    );
  }

  if (!existsSync(executablePath)) {
    reasons.push(`missing Electron executable ${executablePath}`);
  }

  return {
    ready: reasons.length === 0,
    source: "package",
    packageRoot,
    packageVersion,
    expectedPlatformPath,
    pathFile,
    distVersionFile,
    executablePath,
    reasons,
  };
}

export function runElectronInstaller({
  packageRoot,
  environment = process.env,
} = {}) {
  const installScript = resolveElectronInstallerPath(packageRoot);
  return spawnSync(process.execPath, [installScript], {
    cwd: packageRoot,
    env: environment,
    stdio: "inherit",
    shell: false,
  });
}

function formatInstallerFailure(result) {
  if (result?.error) {
    return result.error.message;
  }
  if (result?.signal) {
    return `terminated by ${result.signal}`;
  }
  return `exit ${result?.status ?? "unknown"}`;
}

export function ensureElectronRuntime({
  packageRoot = resolveElectronPackageRoot(),
  platform = process.platform,
  environment = process.env,
  install = runElectronInstaller,
  log = (message) => console.log(message),
} = {}) {
  const before = inspectElectronRuntime({ packageRoot, platform, environment });
  if (before.ready) {
    return { ...before, installed: false };
  }

  if (before.source === "override") {
    throw new Error(before.reasons.join("\n"));
  }

  log(
    `[desktop] Electron ${before.packageVersion} runtime is missing or incomplete; ` +
      "downloading it now.",
  );
  for (const reason of before.reasons) {
    log(`[desktop]   - ${reason}`);
  }

  const result = install({ packageRoot, environment, platform });
  if (result?.status !== 0 || result?.error || result?.signal) {
    throw new Error(
      `Electron runtime installation failed (${formatInstallerFailure(result)}).\n` +
        "Retry with `pnpm --filter @noquitlingo/desktop desktop:runtime:ensure`.\n" +
        "If GitHub downloads are unavailable, set ELECTRON_MIRROR to a trusted mirror and retry.",
    );
  }

  const after = inspectElectronRuntime({ packageRoot, platform, environment });
  if (!after.ready) {
    throw new Error(
      "Electron's installer completed but the runtime is still incomplete:\n" +
        after.reasons.map((reason) => `  - ${reason}`).join("\n"),
    );
  }

  log(`[desktop] Electron runtime ready: ${after.executablePath}`);
  return { ...after, installed: true };
}
