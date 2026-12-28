// Keep native npm dependencies out of app.asar and other platforms' packages.
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createRequire, findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { buildEngines } from "./build-podcast-engines.mjs";
import { transcriberTarget } from "../src/main/podcastTranscription/native/platform.mjs";

const target = transcriberTarget(process.platform, process.arch);
if (!target)
  throw new Error(
    `Unsupported transcriber host: ${process.platform}-${process.arch}`,
  );
const windows = process.platform === "win32";
if (
  process.platform === "linux" &&
  !process.report.getReport().header.glibcVersionRuntime
)
  throw new Error("The Linux podcast transcriber requires glibc");

const desktop = join(import.meta.dirname, "..");
const source = join(desktop, "src/main/podcastTranscription");
const output = join(desktop, "resources/podcast-transcriber", target.folder);
const require = createRequire(import.meta.url);
const { devDependencies } = require("../package.json");

function copy(from, to) {
  if (!statSync(from).size) throw new Error(`Empty transcriber asset: ${from}`);
  mkdirSync(dirname(to), { recursive: true });
  copyFileSync(from, to);
}

// Resolve optional platform packages from their actual owner. A missing
// prebuild must fail packaging, not fall back to a developer's local build.
function stagePackage(name, version, files, from = import.meta.url) {
  const manifest = findPackageJSON(name, from);
  if (!manifest || require(manifest).version !== version) {
    throw new Error(
      `Expected the pinned transcriber dependency ${name}@${version}`,
    );
  }
  for (const file of ["package.json", ...files]) {
    copy(
      join(dirname(manifest), file),
      join(output, "node_modules", name, file),
    );
  }
  return manifest;
}

const decoder = join(source, "native", "decoder");
const build = join(decoder, "target");
execFileSync(
  "cargo",
  ["+1.98.1", "build", "--locked", "--release", "--target-dir", build],
  { cwd: decoder, stdio: "inherit" },
);

// Ship the original notices and exact source locations of the locked crates,
// including the unmodified MPL-2.0 codecs. No second dependency list to drift.
function stageDecoderNotices() {
  const { packages } = JSON.parse(
    execFileSync(
      "cargo",
      ["+1.98.1", "metadata", "--locked", "--offline", "--format-version", "1"],
      { cwd: decoder, encoding: "utf8" },
    ),
  );
  const notices = [];
  for (const pkg of packages) {
    if (!pkg.source) continue;
    const directory = dirname(pkg.manifest_path);
    const files = readdirSync(directory).filter((name) =>
      /^(LICENSE|NOTICE|COPYING|COPYRIGHT)/i.test(name),
    );
    if (!files.length) throw new Error(`Missing license for ${pkg.name}`);
    notices.push(
      `${pkg.name} ${pkg.version} — ${pkg.license}`,
      `Source: https://crates.io/api/v1/crates/${pkg.name}/${pkg.version}/download`,
      ...files.map((file) => readFileSync(join(directory, file), "utf8")),
    );
  }
  writeFileSync(join(output, "DECODER-NOTICES.txt"), notices.join("\n"));
}

// Never leave stale backend libraries in the directory scanned by ggml.
rmSync(output, { recursive: true, force: true });
for (const file of [
  "utility.mjs",
  "platform.mjs",
  "decode.mjs",
  "inference.mjs",
  "alignment.mjs",
  "whisper.mjs",
  "fbank.mjs",
  "funasr.mjs",
]) {
  copy(join(source, "native", file), join(output, file));
}
copy(join(build, "release", target.decoder), join(output, target.decoder));
stageDecoderNotices();
copy(join(source, "MODEL-NOTICES.txt"), join(output, "MODEL-NOTICES.txt"));

if (windows) await buildEngines(join(source, "native"), output);

const version = devDependencies["transcribe-cpp"];
const binding = stagePackage("transcribe-cpp", version, [
  "LICENSE",
  "dist/_generated.js",
  "dist/abi.js",
  "dist/cuda.js",
  "dist/errors.js",
  "dist/ffi.js",
  "dist/index.js",
  "dist/loader.js",
  "dist/native.js",
  "dist/types.js",
  "dist/version.js",
]);
// Each pinned provider ships a different set of CPU dispatch libraries.
const provider = findPackageJSON(target.provider, binding);
if (!provider)
  throw new Error(`Missing ${target.provider}; install optional dependencies`);
const libraries = require(provider).files.filter((file) =>
  /^(?:lib)?(?:transcribe|ggml[-\w]*)\.(?:dll|so|dylib)$/.test(file),
);
if (!libraries.some((file) => /^(?:lib)?transcribe\./.test(file)))
  throw new Error(`Missing native library for ${target.provider}`);
stagePackage(
  target.provider,
  version,
  [
    "contract.json",
    ...libraries,
    "licenses/LICENSE",
    "licenses/LICENSE.ggml",
    "licenses/LICENSE.miniz",
    "licenses/LICENSE.silero_vad",
  ],
  binding,
);

const koffi = stagePackage("koffi", devDependencies.koffi, [
  "index.js",
  "src/koffi/index.js",
  "src/koffi/src/static.js",
  "LICENSE.txt",
  "vendor/node-addon-api/LICENSE.md",
  "vendor/node-api-headers/LICENSE",
]);
stagePackage(
  target.koffi,
  devDependencies.koffi,
  ["index.js", target.binary],
  koffi,
);
console.log(`Staged transcribe-cpp ${version} with ${target.provider}`);
