import { existsSync, mkdirSync, rmSync } from "node:fs";
import { chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = join(__dirname, "..", "..", "..");

const isWin = process.platform === "win32";
const outputFileName = isWin
  ? "lumoralingo-backend.exe"
  : "lumoralingo-backend";
const sidecarDir = join(repoRoot, "apps", "desktop", "resources", "backend");
const outputPath = join(sidecarDir, outputFileName);
const tmpDir = join(repoRoot, "apps", "desktop", ".tmp", "pyinstaller");
const webDistDir = join(repoRoot, "apps", "web", "dist");
const sidecarEntryScript = join(
  repoRoot,
  "scripts",
  "desktop_sidecar_backend.py",
);

function runCommand(command, args, cwd = repoRoot) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: isWin,
    env: process.env,
  });

  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed with exit code ${result.status}`,
    );
  }
}

function main() {
  mkdirSync(sidecarDir, { recursive: true });
  rmSync(tmpDir, { recursive: true, force: true });

  const dataSeparator = isWin ? ";" : ":";

  runCommand("pnpm", ["--filter", "@lumoralingo/web", "build"]);
  if (!existsSync(webDistDir)) {
    throw new Error(`Web dist directory not found at ${webDistDir}`);
  }
  runCommand("uv", ["--version"]);
  runCommand("uv", [
    "run",
    "--with",
    "pyinstaller",
    "pyinstaller",
    "--noconfirm",
    "--clean",
    "--onefile",
    "--name",
    "lumoralingo-backend",
    "--distpath",
    sidecarDir,
    "--workpath",
    join(tmpDir, "build"),
    "--specpath",
    join(tmpDir, "spec"),
    "--collect-data",
    "app",
    "--add-data",
    `${webDistDir}${dataSeparator}apps/web/dist`,
    sidecarEntryScript,
  ]);

  if (!existsSync(outputPath)) {
    throw new Error(`Sidecar backend binary not found at ${outputPath}`);
  }

  if (!isWin) {
    chmodSync(outputPath, 0o755);
  }

  console.log(`[desktop] Sidecar backend ready: ${outputPath}`);
}

main();
