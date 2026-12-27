// Keep native npm dependencies out of app.asar and other platforms' packages.
import { copyFileSync, mkdirSync, rmSync, statSync } from "node:fs";
import { createRequire, findPackageJSON } from "node:module";
import { dirname, join } from "node:path";
import { buildEngines } from "./build-podcast-engines.mjs";

if (process.platform !== "win32" && process.argv.includes("--for-package")) {
  process.exit(0);
}
if (process.platform !== "win32" || process.arch !== "x64") {
  throw new Error(
    "The Windows podcast transcriber requires a Windows x64 build host",
  );
}

const desktop = join(import.meta.dirname, "..");
const source = join(desktop, "src/main/podcastTranscription");
const output = join(desktop, "resources/podcast-transcriber/win32-x64");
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

// Never leave stale backend DLLs in the directory scanned by ggml.
rmSync(output, { recursive: true, force: true });
for (const file of [
  "utility.mjs",
  "decode.mjs",
  "inference.mjs",
  "alignment.mjs",
  "whisper.mjs",
  "fbank.mjs",
  "funasr.mjs",
]) {
  copy(join(source, "native", file), join(output, file));
}
copy(join(source, "MODEL-NOTICES.txt"), join(output, "MODEL-NOTICES.txt"));

await buildEngines(join(source, "native"), output);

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
stagePackage(
  "@transcribe-cpp/win32-x64-cpu-vulkan",
  version,
  [
    "contract.json",
    "transcribe.dll",
    "ggml.dll",
    "ggml-base.dll",
    "ggml-cpu-alderlake.dll",
    "ggml-cpu-cannonlake.dll",
    "ggml-cpu-cascadelake.dll",
    "ggml-cpu-haswell.dll",
    "ggml-cpu-icelake.dll",
    "ggml-cpu-sandybridge.dll",
    "ggml-cpu-skylakex.dll",
    "ggml-cpu-sse42.dll",
    "ggml-cpu-x64.dll",
    "ggml-vulkan.dll",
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
  "@koromix/koffi-win32-x64",
  devDependencies.koffi,
  ["index.js", "win32_x64/koffi.node"],
  koffi,
);
console.log(`Staged transcribe-cpp ${version} for Windows x64 (CPU + Vulkan)`);
