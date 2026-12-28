#!/usr/bin/env node

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { isolatedChildEnv } from "../src/main/isolatedChildEnv.mjs";
import { verifyPackagedSidecars } from "./verify-packaged-sidecars.mjs";
import { verifyPackagedTranscriber } from "./verify-packaged-transcriber.mjs";

const scriptDir = dirname(fileURLToPath(import.meta.url));
const desktopRoot = join(scriptDir, "..");
const releaseDir = join(desktopRoot, "release");
const MAX_COMMAND_OUTPUT = 32 * 1024 * 1024;

function runCommand(command, args, options = {}) {
  const result = spawnSync(command, args, {
    encoding: "utf8",
    maxBuffer: MAX_COMMAND_OUTPUT,
    shell: false,
    ...options,
    env: isolatedChildEnv(options.env ?? process.env),
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    const stderr = String(result.stderr || "").trim();
    throw new Error(
      `${command} ${args.join(" ")} failed with exit code ${result.status}` +
        (stderr ? `: ${stderr}` : ""),
    );
  }
  return String(result.stdout || "");
}

export function parseDebianControl(text) {
  const fields = new Map();
  let currentKey = null;

  for (const rawLine of String(text).replace(/\r\n/g, "\n").split("\n")) {
    if (!rawLine) {
      currentKey = null;
      continue;
    }
    if (/^[ \t]/.test(rawLine) && currentKey) {
      fields.set(currentKey, `${fields.get(currentKey)}\n${rawLine.slice(1)}`);
      continue;
    }
    const match = rawLine.match(/^([^:]+):\s*(.*)$/);
    if (!match) {
      continue;
    }
    currentKey = match[1].trim();
    fields.set(currentKey, match[2].trim());
  }

  return fields;
}

export function parseDpkgContents(text) {
  const entries = new Map();
  for (const line of String(text).replace(/\r\n/g, "\n").split("\n")) {
    const match = line.match(
      /^(\S{10})\s+([^/\s]+)\/([^\s]+)\s+\d+\s+\S+\s+\S+\s+(\.\/.*?)(?:\s+->\s+.*)?$/,
    );
    if (!match) {
      continue;
    }
    entries.set(match[4], {
      mode: match[1],
      owner: match[2],
      group: match[3],
    });
  }
  return entries;
}

function assertRootOwnedExecutable(entries, archivePath) {
  const entry = entries.get(`./${archivePath}`);
  assert(entry, `${archivePath} must be present in the .deb payload`);
  assert.equal(
    entry.mode,
    "-rwxr-xr-x",
    `${archivePath} must have archive mode 0755 (found ${entry.mode})`,
  );
  assert(
    entry.owner === "0" || entry.owner === "root",
    `${archivePath} must be root-owned in the archive`,
  );
  assert(
    entry.group === "0" || entry.group === "root",
    `${archivePath} must be root-group-owned in the archive`,
  );
}

function assertMode(filePath, expectedMode, label) {
  const stat = statSync(filePath);
  const actualMode = stat.mode & 0o7777;
  assert.equal(
    actualMode,
    expectedMode,
    `${label} must have mode ${expectedMode.toString(8).padStart(4, "0")}; ` +
      `found ${actualMode.toString(8).padStart(4, "0")}`,
  );
  assert(stat.size > 0, `${label} must not be empty`);
}

function requireControlField(fields, name) {
  const value = fields.get(name)?.trim();
  assert(value, `Debian control field ${name} is required`);
  return value;
}

function collectLaunchSurfaceFiles(controlRoot, dataRoot) {
  const files = [];
  for (const name of readdirSync(controlRoot)) {
    const candidate = join(controlRoot, name);
    if (statSync(candidate).isFile()) {
      files.push(candidate);
    }
  }

  const payloadCandidates = [
    join(dataRoot, "usr", "share", "applications", "noquitlingo.desktop"),
    join(
      dataRoot,
      "opt",
      "NoQuitLingo",
      "resources",
      "backend",
      "start-backend.sh",
    ),
    join(
      dataRoot,
      "opt",
      "NoQuitLingo",
      "resources",
      "backend",
      "start-dictionary.sh",
    ),
  ];
  for (const candidate of payloadCandidates) {
    if (existsSync(candidate)) {
      files.push(candidate);
    }
  }
  return files;
}

function assertNoUnsafeSandboxLaunchFlag(controlRoot, dataRoot) {
  for (const filePath of collectLaunchSurfaceFiles(controlRoot, dataRoot)) {
    const text = readFileSync(filePath, "utf8");
    assert.doesNotMatch(
      text,
      /--no-sandbox\b/,
      `${filePath} must not launch Electron with --no-sandbox`,
    );
  }
}

export function verifyExtractedLinuxPackage({
  controlRoot,
  dataRoot,
  controlText,
  contentsText,
}) {
  const fields = parseDebianControl(controlText);
  const packageName = requireControlField(fields, "Package");
  const version = requireControlField(fields, "Version");
  const architecture = requireControlField(fields, "Architecture");
  const maintainer = requireControlField(fields, "Maintainer");
  const homepage = requireControlField(fields, "Homepage");
  const license = requireControlField(fields, "License");

  assert.equal(packageName, "noquitlingo");
  assert.match(version, /^\d+\.\d+\.\d+(?:[-+~][0-9A-Za-z.+~:-]+)?$/);
  assert.match(architecture, /^(amd64|arm64)$/);
  assert.match(maintainer, /^.+\s<[^<>\s]+@[^<>\s]+>$/);
  assert.equal(homepage, "https://noquitlingo.com");
  assert.equal(license, "AGPL-3.0-only");
  assert.equal(requireControlField(fields, "Section"), "education");
  requireControlField(fields, "Depends");
  requireControlField(fields, "Description");

  const appRoot = join(dataRoot, "opt", "NoQuitLingo");
  const mainExecutable = join(appRoot, "noquitlingo");
  const chromeSandbox = join(appRoot, "chrome-sandbox");
  const backendSidecar = join(
    appRoot,
    "resources",
    "backend",
    "noquitlingo-backend",
  );
  const dictionarySidecar = join(
    appRoot,
    "resources",
    "backend",
    "noquitlingo-dictionary-service",
  );
  const appAsar = join(appRoot, "resources", "app.asar");

  assertMode(mainExecutable, 0o755, "NoQuitLingo executable");
  assertMode(chromeSandbox, 0o755, "Chromium sandbox helper");
  assertMode(backendSidecar, 0o755, "Backend sidecar");
  assertMode(dictionarySidecar, 0o755, "Dictionary sidecar");
  assert(statSync(appAsar).size > 0, "resources/app.asar must not be empty");
  verifyPackagedTranscriber(
    join(appRoot, "resources"),
    "linux",
    architecture === "amd64" ? "x64" : "arm64",
  );

  const contents = parseDpkgContents(contentsText);
  assertRootOwnedExecutable(contents, "opt/NoQuitLingo/noquitlingo");
  assertRootOwnedExecutable(contents, "opt/NoQuitLingo/chrome-sandbox");
  assertRootOwnedExecutable(
    contents,
    "opt/NoQuitLingo/resources/backend/noquitlingo-backend",
  );
  assertRootOwnedExecutable(
    contents,
    "opt/NoQuitLingo/resources/backend/noquitlingo-dictionary-service",
  );

  const profilePath = join(appRoot, "resources", "apparmor-profile");
  const profile = readFileSync(profilePath, "utf8");
  assert.match(profile, /^abi <abi\/4\.0>,$/m);
  assert.match(
    profile,
    /^profile "noquitlingo" "\/opt\/NoQuitLingo\/noquitlingo" flags=\(unconfined\) \{$/m,
  );
  assert.match(profile, /^\s*userns\s*,$/m);
  assert.doesNotMatch(
    profile,
    /\/opt\/NoQuitLingo\/\*\*|profile\s+noquitlingo\s+\*+/,
    "AppArmor profile must remain scoped to the exact executable",
  );

  const postinst = readFileSync(join(controlRoot, "postinst"), "utf8");
  assert.match(postinst, /unshare --user true/);
  assert.match(postinst, /chmod 4755 '\/opt\/NoQuitLingo\/chrome-sandbox'/);
  assert.match(postinst, /chmod 0755 '\/opt\/NoQuitLingo\/chrome-sandbox'/);
  assert.match(postinst, /apparmor_status --enabled/);
  assert.match(postinst, /apparmor_parser --skip-kernel-load --debug/);
  assert.match(
    postinst,
    /cp -f "\$APPARMOR_PROFILE_SOURCE" "\$APPARMOR_PROFILE_TARGET"/,
  );
  assert.match(
    postinst,
    /APPARMOR_PROFILE_TARGET='\/etc\/apparmor\.d\/noquitlingo'/,
  );
  assert.match(postinst, /apparmor_parser --replace/);

  const postrm = readFileSync(join(controlRoot, "postrm"), "utf8");
  assert.match(
    postrm,
    /APPARMOR_PROFILE_DEST='\/etc\/apparmor\.d\/noquitlingo'/,
  );
  assert.match(postrm, /apparmor_parser --remove "\$APPARMOR_PROFILE_DEST"/);

  const desktopEntry = readFileSync(
    join(dataRoot, "usr", "share", "applications", "noquitlingo.desktop"),
    "utf8",
  );
  assert.match(desktopEntry, /^Name=NoQuitLingo$/m);
  assert.match(desktopEntry, /^Exec=\/opt\/NoQuitLingo\/noquitlingo %U$/m);
  assert.match(desktopEntry, /^StartupWMClass=noquitlingo$/m);
  assert.match(desktopEntry, /^MimeType=x-scheme-handler\/noquitlingo;$/m);
  assert.match(desktopEntry, /^Terminal=false$/m);
  assert.match(desktopEntry, /^Categories=Education;$/m);
  assertNoUnsafeSandboxLaunchFlag(controlRoot, dataRoot);

  return {
    packageName,
    version,
    architecture,
    maintainer,
    homepage,
    license,
    mainExecutable,
    backendSidecar,
    dictionarySidecar,
  };
}

export function findNewestDebPath(
  directory = releaseDir,
  { notOlderThanMs = 0 } = {},
) {
  assert(
    existsSync(directory),
    `Linux release directory not found: ${directory}`,
  );
  const candidates = readdirSync(directory)
    .filter((name) => name.endsWith(".deb"))
    .map((name) => {
      const filePath = join(directory, name);
      return { filePath, mtimeMs: statSync(filePath).mtimeMs };
    })
    .filter(({ mtimeMs }) => mtimeMs >= notOlderThanMs)
    .sort((left, right) => right.mtimeMs - left.mtimeMs);
  assert(
    candidates.length > 0,
    `No .deb artifact found in ${directory}` +
      (notOlderThanMs ? " from the current build" : ""),
  );
  return candidates[0].filePath;
}

export function resolveDebPath(value) {
  if (!value) {
    return findNewestDebPath();
  }
  const filePath = isAbsolute(value) ? value : resolve(process.cwd(), value);
  assert(existsSync(filePath), `Linux .deb artifact not found: ${filePath}`);
  assert(filePath.endsWith(".deb"), `Expected a .deb artifact: ${filePath}`);
  return filePath;
}

export async function sha256File(filePath) {
  const hash = createHash("sha256");
  await new Promise((resolveHash, reject) => {
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("error", reject);
    stream.once("end", resolveHash);
  });
  return hash.digest("hex");
}

export async function verifyLinuxPackage({
  debPath,
  verifyRuntime = false,
  writeChecksum = true,
}) {
  assert.equal(
    process.platform,
    "linux",
    ".deb verification must run on Linux",
  );
  const resolvedDebPath = resolveDebPath(debPath);
  const extractionRoot = mkdtempSync(join(tmpdir(), "noquitlingo-deb-verify-"));
  const controlRoot = join(extractionRoot, "control");
  const dataRoot = join(extractionRoot, "data");
  mkdirSync(controlRoot, { recursive: true });
  mkdirSync(dataRoot, { recursive: true });

  try {
    const controlText = runCommand("dpkg-deb", ["--field", resolvedDebPath]);
    const contentsText = runCommand("dpkg-deb", [
      "--contents",
      resolvedDebPath,
    ]);
    runCommand("dpkg-deb", ["--control", resolvedDebPath, controlRoot]);
    runCommand("dpkg-deb", ["--extract", resolvedDebPath, dataRoot]);

    const report = verifyExtractedLinuxPackage({
      controlRoot,
      dataRoot,
      controlText,
      contentsText,
    });
    let sidecars = null;
    if (verifyRuntime) {
      sidecars = await verifyPackagedSidecars(report);
    }

    const checksum = await sha256File(resolvedDebPath);
    const checksumPath = `${resolvedDebPath}.sha256`;
    if (writeChecksum) {
      writeFileSync(
        checksumPath,
        `${checksum}  ${basename(resolvedDebPath)}\n`,
        { encoding: "utf8", mode: 0o644 },
      );
    }
    return {
      ...report,
      debPath: resolvedDebPath,
      checksum,
      checksumPath: writeChecksum ? checksumPath : null,
      sidecars,
    };
  } finally {
    rmSync(extractionRoot, { recursive: true, force: true });
  }
}

function parseArguments(argv) {
  const options = {
    debPath: null,
    verifyRuntime: false,
    writeChecksum: true,
    json: false,
  };
  for (const argument of argv) {
    if (argument === "--runtime") {
      options.verifyRuntime = true;
    } else if (argument === "--no-checksum") {
      options.writeChecksum = false;
    } else if (argument === "--json") {
      options.json = true;
    } else if (argument === "--help" || argument === "-h") {
      options.help = true;
    } else if (argument.startsWith("-")) {
      throw new Error(`Unknown option: ${argument}`);
    } else if (options.debPath) {
      throw new Error("Only one .deb path may be provided.");
    } else {
      options.debPath = argument;
    }
  }
  return options;
}

function printHelp() {
  console.log(`Usage: node scripts/verify-linux-package.mjs [artifact.deb] [options]

Options:
  --runtime       Launch both bundled sidecars and verify their /readyz endpoints
  --no-checksum   Do not write the adjacent .deb.sha256 file
  --json          Print the verification report as JSON
  -h, --help      Show this help`);
}

async function main() {
  const options = parseArguments(process.argv.slice(2));
  if (options.help) {
    printHelp();
    return;
  }
  const report = await verifyLinuxPackage(options);
  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }
  console.log(`Linux package verified: ${report.debPath}`);
  console.log(
    `  package=${report.packageName} version=${report.version} architecture=${report.architecture}`,
  );
  console.log(
    "  chrome-sandbox archive=0755 installer=official userns/SUID fallback",
  );
  console.log("  AppArmor=electron-builder official userns profile");
  if (report.sidecars) {
    console.log("  backend sidecar=/readyz ready, database connected");
    console.log(
      `  dictionary sidecar=/readyz ${report.sidecars.dictionary.status}`,
    );
  }
  if (report.checksumPath) {
    console.log(`  sha256=${report.checksum}`);
    console.log(`  checksum=${report.checksumPath}`);
  }
}

if (fileURLToPath(import.meta.url) === resolve(process.argv[1] || "")) {
  main().catch((error) => {
    console.error(
      error instanceof Error ? error.stack || error.message : String(error),
    );
    process.exitCode = 1;
  });
}
