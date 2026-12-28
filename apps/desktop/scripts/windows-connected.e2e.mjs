// Run the actual NSIS payload with disposable profiles and no live accounts.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { extractFile, listPackage } from "@electron/asar";
import { verifyPackagedTranscriber } from "./verify-packaged-transcriber.mjs";

const root = join(import.meta.dirname, "../release/win-unpacked");
const resources = join(root, "resources");
assert(!existsSync(join(resources, "backend")), "Unexpected Python sidecars");
assert(existsSync(join(resources, "web/index.html")));
assert(!existsSync(join(resources, "web/sw.js")));
assert(existsSync(join(resources, "mdict/win32/x64/mdict-host.exe")));

// The native worker and its private node_modules must survive extraResources
// intact outside app.asar. Model weights are downloaded only on request.
const worker = verifyPackagedTranscriber(resources, "win32", "x64");
const files = (dir) => readdirSync(dir, { recursive: true }).sort();
assert.deepEqual(
  files(worker),
  files(
    join(import.meta.dirname, "../resources/podcast-transcriber/win32-x64"),
  ),
);
const provider = "node_modules/@transcribe-cpp/win32-x64-cpu-vulkan";
for (const file of [
  "alignment.mjs",
  "whisper.mjs",
  "funasr.mjs",
  "fbank.mjs",
  "qwen-aligner.dll",
  "podcast-whisper.dll",
  "node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll",
  "node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node",
  `${provider}/ggml-cpu-x64.dll`,
  `${provider}/ggml-vulkan.dll`,
]) {
  assert(existsSync(join(worker, file)), `Missing transcriber file: ${file}`);
}
assert(
  !files(worker).some((file) => /\.(pyd|py|whl)$|python.*\.dll$/i.test(file)),
);

// Check the Windows filter against the installed updater graph, not a second
// copy of its allowlist. Notice-only directories are not runtime packages.
function checkRuntimePackages() {
  const expected = new Set();
  function visit(name, from) {
    const require = createRequire(from);
    const path = require.resolve(`${name}/package.json`);
    const { version, dependencies } = require(path);
    const id = `${name}@${version}`;
    if (expected.has(id)) return;
    expected.add(id);
    for (const child of Object.keys(dependencies ?? {})) visit(child, path);
  }
  visit("electron-updater", import.meta.url);

  const archive = join(resources, "app.asar");
  const actual = [];
  for (const entry of listPackage(archive)) {
    const path = entry.replaceAll("\\", "/");
    assert(!path.endsWith(".map"), `Unexpected source map: ${path}`);
    if (!/\/node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(path)) {
      continue;
    }
    const { name, version } = JSON.parse(extractFile(archive, entry.slice(1)));
    actual.push(`${name}@${version}`);
  }
  assert.deepEqual(actual.sort(), [...expected].sort());
  for (const notice of [
    "@noquitlingo/shared/src/speech/nano/assets/NOTICE.txt",
    "@noquitlingo/ui-tokens/assets/provider-sign-in/GoogleSans-OFL.txt",
  ]) {
    assert(extractFile(archive, join("node_modules", notice)).length > 0);
  }
}
checkRuntimePackages();

await import("./packaged-client.e2e.mjs");
