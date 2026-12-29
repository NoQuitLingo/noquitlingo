import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import { listPackage } from "@electron/asar";
import { transcriberTarget } from "../src/main/podcastTranscription/native/platform.mjs";

export function verifyComicHelper(dir, platform, runProbe = false) {
  const helper = platform === "win32" ? "comic-ocr.exe" : "comic-ocr";
  const expected = [
    "Apache-2.0.txt",
    "MODEL-NOTICES.txt",
    "RUST-NOTICES.txt",
    helper,
  ];
  assert.deepEqual(readdirSync(dir).sort(), expected.sort());
  for (const file of expected) {
    const stat = statSync(join(dir, file));
    assert(
      stat.isFile() && stat.size,
      `Invalid packaged comic OCR file: ${file}`,
    );
    if (file === helper && platform !== "win32") assert(stat.mode & 0o111);
  }
  // Only launch a freshly built binary. Static .deb inspection must not run
  // anything from the archive, which might target another CPU architecture.
  if (runProbe) {
    assert.equal(
      execFileSync(join(dir, helper), ["--version"], {
        encoding: "utf8",
        timeout: 15000,
      }).trim(),
      "comic-ocr 0.1.0",
    );
  }
}

// Check the actual artifact without requiring a local native build to inspect it.
export function verifyPackagedTranscriber(
  resources,
  platform,
  arch,
  { runProbe = false } = {},
) {
  const target = transcriberTarget(platform, arch);
  assert(target, `Unsupported packaged transcriber: ${platform}-${arch}`);
  const comic = join(resources, "comic-ocr");
  assert.deepEqual(readdirSync(comic), [target.folder]);
  verifyComicHelper(join(comic, target.folder), platform, runProbe);
  const root = join(resources, "podcast-transcriber");
  assert.deepEqual(readdirSync(root), [target.folder]);
  const worker = join(root, target.folder);
  const provider = `node_modules/${target.provider}`;
  const library = {
    win32: "transcribe.dll",
    darwin: "libtranscribe.dylib",
    linux: "libtranscribe.so",
  }[platform];
  for (const file of [
    "utility.mjs",
    "platform.mjs",
    "decode.mjs",
    "inference.mjs",
    target.decoder,
    "DECODER-NOTICES.txt",
    "MODEL-NOTICES.txt",
    "node_modules/transcribe-cpp/package.json",
    "node_modules/transcribe-cpp/dist/index.js",
    "node_modules/transcribe-cpp/LICENSE",
    "node_modules/koffi/package.json",
    "node_modules/koffi/index.js",
    "node_modules/koffi/LICENSE.txt",
    `node_modules/${target.koffi}/package.json`,
    `node_modules/${target.koffi}/${target.binary}`,
    `${provider}/package.json`,
    `${provider}/contract.json`,
    `${provider}/licenses/LICENSE`,
    `${provider}/${library}`,
  ]) {
    const stat = statSync(join(worker, file));
    assert(stat.isFile() && stat.size, `Invalid packaged transcriber: ${file}`);
  }

  const weights = /\.(gguf|safetensors|tiktoken|onnx)$|model\.bin$/i;
  for (const path of readdirSync(resources, { recursive: true })) {
    assert.doesNotMatch(path, weights, `Unexpected bundled model: ${path}`);
  }
  for (const path of listPackage(join(resources, "app.asar"))) {
    assert.doesNotMatch(path, weights, `Unexpected bundled model: ${path}`);
    assert.doesNotMatch(path, /[/\\](podcast-transcriber|comic-ocr)[/\\]/);
  }
  return worker;
}

// electron-builder's ${platform} is the host, ${arch} is the requested target.
// Require a native build and keep every staged library, dependency and notice.
export function afterPack({ appOutDir, electronPlatformName, packager }) {
  assert.equal(
    electronPlatformName,
    process.platform,
    "Build on the target OS",
  );
  const worker = verifyPackagedTranscriber(
    packager.getResourcesDir(appOutDir),
    process.platform,
    process.arch,
    { runProbe: true },
  );
  const staged = join(
    packager.projectDir,
    "resources/podcast-transcriber",
    basename(worker),
  );
  const files = (dir) => readdirSync(dir, { recursive: true }).sort();
  assert.deepEqual(files(worker), files(staged));
}
