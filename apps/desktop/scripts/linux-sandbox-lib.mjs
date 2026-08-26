import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  readFileSync,
  readdirSync,
  realpathSync,
  statSync,
} from "node:fs";
import { createRequire } from "node:module";
import { dirname, join, posix, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const scriptDir = dirname(fileURLToPath(import.meta.url));

export const desktopRoot = resolve(scriptDir, "..");
export const workspaceRoot = resolve(desktopRoot, "../..");

export function parseOsRelease(value) {
  const result = {};
  for (const line of String(value || "").split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) {
      continue;
    }
    const separator = trimmed.indexOf("=");
    if (separator <= 0) {
      continue;
    }
    const key = trimmed.slice(0, separator);
    let parsedValue = trimmed.slice(separator + 1);
    if (
      parsedValue.length >= 2 &&
      ((parsedValue.startsWith('"') && parsedValue.endsWith('"')) ||
        (parsedValue.startsWith("'") && parsedValue.endsWith("'")))
    ) {
      parsedValue = parsedValue.slice(1, -1);
    }
    result[key] = parsedValue.replace(/\\([\\"'$`])/g, "$1");
  }
  return result;
}

export function decodeMountInfoPath(value) {
  return String(value || "").replace(/\\([0-7]{3})/g, (_match, octal) =>
    String.fromCharCode(Number.parseInt(octal, 8)),
  );
}

function isPathInside(targetPath, mountPoint) {
  if (mountPoint === "/") {
    return targetPath.startsWith("/");
  }
  return (
    targetPath === mountPoint ||
    targetPath.startsWith(`${mountPoint}${posix.sep}`)
  );
}

export function findMountForPath(targetPath, mountInfoText) {
  const normalizedTarget = posix.resolve(targetPath);
  let best = null;

  for (const line of String(mountInfoText || "").split(/\r?\n/)) {
    const [left, right] = line.split(" - ");
    if (!left || !right) {
      continue;
    }
    const leftFields = left.split(" ");
    const rightFields = right.split(" ");
    if (leftFields.length < 6 || rightFields.length < 3) {
      continue;
    }
    const mountPoint = decodeMountInfoPath(leftFields[4]);
    if (!isPathInside(normalizedTarget, mountPoint)) {
      continue;
    }
    if (best && best.mountPoint.length >= mountPoint.length) {
      continue;
    }
    const options = new Set(
      `${leftFields[5]},${rightFields.slice(2).join(",")}`
        .split(",")
        .filter(Boolean),
    );
    best = {
      mountPoint,
      fileSystem: rightFields[0],
      source: decodeMountInfoPath(rightFields[1]),
      options: [...options].sort(),
      noSuid: options.has("nosuid"),
    };
  }

  return best;
}

export function inspectExecutable(pathname, mountInfoText = "") {
  if (!pathname || !existsSync(pathname)) {
    return {
      path: pathname || null,
      exists: false,
      realPath: null,
      uid: null,
      gid: null,
      mode: null,
      modeOctal: null,
      setuid: false,
      executable: false,
      mount: null,
    };
  }

  const realPath = realpathSync(pathname);
  const metadata = statSync(realPath);
  const mode = metadata.mode & 0o7777;
  return {
    path: pathname,
    exists: true,
    realPath,
    uid: metadata.uid,
    gid: metadata.gid,
    mode,
    modeOctal: mode.toString(8).padStart(4, "0"),
    setuid: Boolean(mode & 0o4000),
    executable: Boolean(mode & 0o111),
    mount: mountInfoText ? findMountForPath(realPath, mountInfoText) : null,
  };
}

export function isUsableSuidHelper(info) {
  return Boolean(
    info?.exists &&
    info.uid === 0 &&
    info.setuid &&
    info.executable &&
    !info.mount?.noSuid,
  );
}

export function escapeAppArmorQuoted(value) {
  const normalized = String(value);
  if (/[\0\r\n]/.test(normalized)) {
    throw new Error(
      "AppArmor values must not contain NUL or newline characters.",
    );
  }
  return normalized.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function buildDevProfileIdentity({ root = workspaceRoot, uid }) {
  const normalizedRoot = realpathSync(root);
  const digest = createHash("sha256")
    .update(normalizedRoot)
    .digest("hex")
    .slice(0, 12);
  const normalizedUid = Number.isInteger(uid) ? uid : "unknown";
  return `lumoralingo-electron-dev-${normalizedUid}-${digest}`;
}

export function createDevAppArmorProfile({
  profileName,
  electronBinary,
  root = workspaceRoot,
}) {
  const escapedName = escapeAppArmorQuoted(profileName);
  const escapedBinary = escapeAppArmorQuoted(electronBinary);
  const escapedRoot = escapeAppArmorQuoted(root);
  return `# Managed by LumoraLingo Linux sandbox tooling.
# Workspace: ${escapedRoot}
# Re-run sandbox:setup:apparmor if the Electron binary path changes.
abi <abi/4.0>,
include <tunables/global>

profile "${escapedName}" "${escapedBinary}" flags=(unconfined) {
  userns,

  # Site-specific additions and overrides.
  include if exists <local/${escapedName}>
}
`;
}

export function resolveElectronPaths(overrideBinary) {
  if (overrideBinary) {
    const binary = realpathSync(resolve(overrideBinary));
    return {
      packageRoot: dirname(dirname(binary)),
      binary,
      helper: join(dirname(binary), "chrome-sandbox"),
    };
  }

  const packageJsonPath = require.resolve("electron/package.json", {
    paths: [desktopRoot, workspaceRoot],
  });
  const packageRoot = dirname(packageJsonPath);
  const binary = join(packageRoot, "dist", "electron");
  return {
    packageRoot,
    binary: existsSync(binary) ? realpathSync(binary) : binary,
    helper: join(packageRoot, "dist", "chrome-sandbox"),
  };
}

export function readOptionalText(pathname) {
  try {
    return readFileSync(pathname, "utf8");
  } catch {
    return null;
  }
}

export function readKernelFlag(pathname) {
  const value = readOptionalText(pathname)?.trim();
  if (value == null || value === "") {
    return null;
  }
  return value;
}

export function probeUserNamespace() {
  const result = spawnSync("unshare", ["-Ur", "true"], {
    encoding: "utf8",
    timeout: 5_000,
  });
  return {
    available: result.status === 0,
    status: result.status,
    signal: result.signal,
    error: result.error?.message || null,
    stderr: String(result.stderr || "").trim() || null,
  };
}

export function findAppArmorProfilesForBinary(
  electronBinary,
  profileRoot = "/etc/apparmor.d",
) {
  if (!existsSync(profileRoot)) {
    return [];
  }
  const matches = [];
  let entries = [];
  try {
    entries = readdirSync(profileRoot, { withFileTypes: true });
  } catch {
    return matches;
  }

  for (const entry of entries) {
    if (!entry.isFile()) {
      continue;
    }
    const path = join(profileRoot, entry.name);
    try {
      const metadata = statSync(path);
      if (metadata.size > 1024 * 1024) {
        continue;
      }
      const content = readFileSync(path, "utf8");
      if (content.includes(electronBinary) && /\buserns\s*,/.test(content)) {
        const profileName =
          content.match(/profile\s+"([^"]+)"/)?.[1] || entry.name;
        matches.push({ path, profileName });
      }
    } catch {
      // Ignore unreadable or transient files; doctor remains read-only.
    }
  }
  return matches;
}

export function readLoadedAppArmorProfiles() {
  const direct = readOptionalText("/sys/kernel/security/apparmor/profiles");
  if (direct != null) {
    return direct;
  }
  const result = spawnSync("apparmor_status", [], {
    encoding: "utf8",
    timeout: 5_000,
  });
  if (result.status === 0) {
    return String(result.stdout || "");
  }
  return null;
}

export function isAppArmorEnabled() {
  const kernelValue = readOptionalText(
    "/sys/module/apparmor/parameters/enabled",
  )
    ?.trim()
    .toLowerCase();
  if (kernelValue === "y" || kernelValue === "yes" || kernelValue === "1") {
    return true;
  }
  if (kernelValue === "n" || kernelValue === "no" || kernelValue === "0") {
    return false;
  }
  const result = spawnSync("apparmor_status", ["--enabled"], {
    encoding: "utf8",
    timeout: 5_000,
  });
  return result.status === 0;
}

export function evaluateSandboxReadiness(report) {
  if (report.platform !== "linux") {
    return {
      state: "not-applicable",
      ready: true,
      launchAllowed: true,
      reason:
        "Linux Chromium sandbox checks are not required on this platform.",
    };
  }
  if (!report.electron?.exists) {
    return {
      state: "blocked",
      ready: false,
      launchAllowed: false,
      reason:
        "Electron binary is missing; install dependencies before running doctor.",
    };
  }
  if (report.userNamespace?.available) {
    return {
      state: "ready-userns",
      ready: true,
      launchAllowed: true,
      reason: "The current user can create a user namespace.",
    };
  }
  if (report.appArmor?.matchingProfiles?.some((profile) => profile.loaded)) {
    return {
      state: "ready-apparmor-userns",
      ready: true,
      launchAllowed: true,
      reason: "A loaded AppArmor profile grants userns to the Electron binary.",
    };
  }
  if (isUsableSuidHelper(report.chromeSandbox)) {
    return {
      state: "ready-suid",
      ready: true,
      launchAllowed: true,
      reason: "The bundled chrome-sandbox is a usable root-owned SUID helper.",
    };
  }
  if (isUsableSuidHelper(report.chromeDevelSandbox)) {
    return {
      state: "ready-devel-suid",
      ready: true,
      launchAllowed: true,
      reason: "CHROME_DEVEL_SANDBOX points to a usable root-owned SUID helper.",
    };
  }
  if (
    report.appArmor?.matchingProfiles?.some((profile) => profile.loaded == null)
  ) {
    return {
      state: "apparmor-profile-unverified",
      ready: false,
      launchAllowed: true,
      reason:
        "A matching AppArmor userns profile is installed, but the current user cannot inspect the kernel's loaded profile set.",
    };
  }
  return {
    state: "blocked",
    ready: false,
    launchAllowed: false,
    reason:
      "No usable user-namespace, AppArmor allowlist, or root-owned SUID sandbox path was detected.",
  };
}

export function collectSandboxReport({
  platform = process.platform,
  electronBinary,
  profileRoot = "/etc/apparmor.d",
  environment = process.env,
} = {}) {
  const osRelease = parseOsRelease(readOptionalText("/etc/os-release") || "");
  if (platform !== "linux") {
    const report = {
      platform,
      osRelease,
      electron: null,
      chromeSandbox: null,
      chromeDevelSandbox: null,
      kernel: null,
      appArmor: null,
      userNamespace: null,
    };
    return { ...report, readiness: evaluateSandboxReadiness(report) };
  }

  const mountInfo = readOptionalText("/proc/self/mountinfo") || "";
  let paths;
  try {
    paths = resolveElectronPaths(electronBinary);
  } catch (error) {
    paths = {
      packageRoot: null,
      binary: electronBinary ? resolve(electronBinary) : null,
      helper: null,
      resolutionError: error instanceof Error ? error.message : String(error),
    };
  }

  const electronInfo = inspectExecutable(paths.binary, mountInfo);
  const helperInfo = inspectExecutable(paths.helper, mountInfo);
  const develHelperInfo = environment.CHROME_DEVEL_SANDBOX
    ? inspectExecutable(environment.CHROME_DEVEL_SANDBOX, mountInfo)
    : null;
  const matchingProfiles = electronInfo.realPath
    ? findAppArmorProfilesForBinary(electronInfo.realPath, profileRoot)
    : [];
  const loadedProfiles = readLoadedAppArmorProfiles();
  const profilesWithState = matchingProfiles.map((profile) => ({
    ...profile,
    loaded:
      loadedProfiles == null
        ? null
        : loadedProfiles.includes(profile.profileName),
  }));

  const report = {
    platform,
    osRelease,
    electron: {
      ...electronInfo,
      packageRoot: paths.packageRoot,
      resolutionError: paths.resolutionError || null,
    },
    chromeSandbox: helperInfo,
    chromeDevelSandbox: develHelperInfo,
    kernel: {
      unprivilegedUsernsClone: readKernelFlag(
        "/proc/sys/kernel/unprivileged_userns_clone",
      ),
      appArmorRestrictUnprivilegedUserns: readKernelFlag(
        "/proc/sys/kernel/apparmor_restrict_unprivileged_userns",
      ),
    },
    appArmor: {
      enabled: isAppArmorEnabled(),
      profileRoot,
      matchingProfiles: profilesWithState,
      loadedStateKnown: loadedProfiles != null,
    },
    userNamespace: probeUserNamespace(),
  };
  return { ...report, readiness: evaluateSandboxReadiness(report) };
}
