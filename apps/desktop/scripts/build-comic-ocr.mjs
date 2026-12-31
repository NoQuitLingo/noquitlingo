import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { verifyComicHelper } from "./verify-packaged-transcriber.mjs";

const root = fileURLToPath(new URL("../", import.meta.url));
const cwd = join(root, "src/main/comicOcr/native");
const platform = `${process.platform}-${process.arch}`;
const dest = join(root, "resources/comic-ocr", platform);
const name = process.platform === "win32" ? "comic-ocr.exe" : "comic-ocr";
const target = resolve(cwd, process.env.CARGO_TARGET_DIR || "target");
// Use the same pinned Rust as mdict. Only the CPU executable is bundled.
const env = {
  ...process.env,
  RUSTUP_TOOLCHAIN: process.env.RUSTUP_TOOLCHAIN || "1.98.1",
};
execFileSync("cargo", ["build", "--locked", "--release"], {
  cwd,
  stdio: "inherit",
  env,
});

// The native build fetched only its own target's crates. Collect their
// notices offline from that same locked dependency graph.
function stageNotices() {
  const options = { cwd, env, encoding: "utf8", maxBuffer: 16 * 1024 * 1024 };
  const host = execFileSync("rustc", ["--print", "host-tuple"], options).trim();
  const { packages } = JSON.parse(
    execFileSync(
      "cargo",
      [
        "metadata",
        "--format-version",
        "1",
        "--locked",
        "--offline",
        "--filter-platform",
        host,
      ],
      options,
    ),
  );
  const notices = [];
  for (const pkg of packages) {
    if (!pkg.source) continue;
    const directory = dirname(pkg.manifest_path);
    const files = readdirSync(directory)
      .filter((name) => /^(LICENSE|NOTICE|COPYRIGHT|COPYING)/i.test(name))
      .sort();
    notices.push(
      `${pkg.name} ${pkg.version} — ${pkg.license}`,
      `Source: https://crates.io/api/v1/crates/${pkg.name}/${pkg.version}/download`,
    );
    if (files.length) {
      for (const file of files)
        notices.push(readFileSync(join(directory, file), "utf8"));
    } else if (pkg.name === "pulp-wasm-simd-flag") {
      // The small flag crate shares pulp's repository-level MIT license.
      const pulp = packages.find(
        (p) => p.name === "pulp" && p.repository === pkg.repository,
      );
      if (!pulp) throw new Error("Missing pulp workspace license");
      notices.push(
        readFileSync(join(dirname(pulp.manifest_path), "LICENSE"), "utf8"),
      );
    } else if (["Apache-2.0", "MIT OR Apache-2.0"].includes(pkg.license)) {
      notices.push("Distributed under Apache-2.0. See Apache-2.0.txt.");
    } else {
      throw new Error(`Missing license for ${pkg.name}`);
    }
  }
  writeFileSync(join(dest, "RUST-NOTICES.txt"), notices.join("\n"));
}
mkdirSync(dest, { recursive: true });
const executable = join(dest, name);
// A running development worker may still have the previous executable mapped.
const staged = `${executable}.${process.pid}.tmp`;
try {
  copyFileSync(join(target, "release", name), staged);
  if (process.platform !== "win32") chmodSync(staged, 0o755);
  renameSync(staged, executable);
} finally {
  rmSync(staged, { force: true });
}
for (const file of ["MODEL-NOTICES.txt", "Apache-2.0.txt"])
  copyFileSync(join(cwd, "..", file), join(dest, file));
stageNotices();
verifyComicHelper(dest, process.platform, true);
console.log(`Built comic OCR helper for ${platform}`);
