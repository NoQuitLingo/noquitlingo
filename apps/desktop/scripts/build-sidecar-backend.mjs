import { existsSync, mkdirSync, rmSync } from "node:fs";
import { chmodSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { isolatedChildEnv } from "../src/main/isolatedChildEnv.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const repoRoot = join(__dirname, "..", "..", "..");

const isWin = process.platform === "win32";
const sidecarDir = join(repoRoot, "apps", "desktop", "resources", "backend");
const tmpDir = join(repoRoot, "apps", "desktop", ".tmp", "pyinstaller");
const webDistDir = join(repoRoot, "apps", "web", "dist");
// Never freeze optional local GPU/OCR engines from a developer's existing .venv.
// The standard sidecar contains locked runtime dependencies, not development extras.
const uvRuntimeArgs = ["run", "--isolated", "--no-default-groups", "--locked"];
// Keep ad-hoc macOS builds on the release workflow's freezer version.
const freezer =
  process.platform === "darwin" ? "pyinstaller==6.22.3" : "pyinstaller";

const buildTargets = [
  {
    name: "noquitlingo-backend",
    entryScript: join(repoRoot, "scripts", "desktop_sidecar_backend.py"),
    extraArgs: [
      "--paths",
      repoRoot,
      "--hidden-import",
      "passlib.handlers.bcrypt",
      "--hidden-import",
      "indexed_gzip.indexed_gzip",
      "--collect-data",
      "pypinyin",
      "--add-data",
      `${join(repoRoot, "app", "prompts.yaml")}${isWin ? ";" : ":"}app`,
      "--add-data",
      `${webDistDir}${isWin ? ";" : ":"}apps/web/dist`,
    ],
  },
  {
    name: "noquitlingo-dictionary-service",
    entryScript: join(repoRoot, "scripts", "desktop_sidecar_dictionary.py"),
    extraArgs: [
      "--paths",
      join(repoRoot, "apps", "services", "dictionary-service"),
    ],
  },
];

function runCommand(command, args, cwd = repoRoot) {
  const result = spawnSync(command, args, {
    cwd,
    stdio: "inherit",
    shell: isWin,
    env: isolatedChildEnv(process.env),
  });

  if (result.status !== 0) {
    throw new Error(
      `${command} ${args.join(" ")} failed with exit code ${result.status}`,
    );
  }
}

function main() {
  // Release CI builds Web and installs the Python environment before unlocking
  // the signing key. Embedded --onefile libraries cannot be signed afterwards.
  const macRelease = process.argv.includes("--mac-release");
  if (macRelease) {
    if (
      process.platform !== "darwin" ||
      process.arch !== "arm64" ||
      !/^[0-9A-F]{40}$/.test(process.env.CSC_NAME ?? "")
    ) {
      throw new Error(
        "Mac release requires an ARM64 Mac and a signing identity",
      );
    }
  } else {
    runCommand("pnpm", ["--filter", "@noquitlingo/web", "build"]);
  }
  if (!existsSync(webDistDir)) {
    throw new Error(`Web dist directory not found at ${webDistDir}`);
  }
  // Generic `dist` targets the current OS. Explicit sidecar builds remain available.
  if (isWin && process.argv.includes("--for-package")) return;

  mkdirSync(sidecarDir, { recursive: true });
  rmSync(tmpDir, { recursive: true, force: true });
  const dataSeparator = isWin ? ";" : ":";
  runCommand("uv", ["--version"]);
  if (isWin) {
    runCommand("uv", [
      ...uvRuntimeArgs,
      "python",
      "-m",
      "scripts.prepare_desktop_sqlite_runtime",
    ]);
  }
  for (const target of buildTargets) {
    const outputFileName = isWin ? `${target.name}.exe` : target.name;
    const outputPath = join(sidecarDir, outputFileName);
    const args = [
      ...(macRelease
        ? ["run", "--no-sync", "--offline"]
        : [...uvRuntimeArgs, "--with", freezer]),
      "pyinstaller",
      ...(macRelease ? ["--codesign-identity", process.env.CSC_NAME] : []),
      "--noconfirm",
      "--clean",
      "--onefile",
      "--name",
      target.name,
      "--distpath",
      sidecarDir,
      "--workpath",
      join(tmpDir, "build", target.name),
      "--specpath",
      join(tmpDir, "spec", target.name),
      ...target.extraArgs.map((value) =>
        value.includes("apps/web/dist")
          ? `${webDistDir}${dataSeparator}apps/web/dist`
          : value,
      ),
      ...(isWin
        ? [
            "--add-binary",
            `${join(repoRoot, "apps", "desktop", ".tmp", "sqlite-runtime", "sqlite3.dll")};sqlite-runtime`,
            "--runtime-hook",
            join(repoRoot, "scripts", "desktop_sqlite_runtime_hook.py"),
          ]
        : []),
      target.entryScript,
    ];
    runCommand("uv", args);

    if (!existsSync(outputPath)) {
      throw new Error(`Sidecar binary not found at ${outputPath}`);
    }

    if (!isWin) {
      chmodSync(outputPath, 0o755);
    }

    // Signed packages run this probe on the copied app with the keychain locked.
    if (!macRelease && target.name === "noquitlingo-backend") {
      runCommand(outputPath, ["--sqlite-runtime-probe"]);
    }

    console.log(`[desktop] Sidecar ready: ${outputPath}`);
  }
}

main();
