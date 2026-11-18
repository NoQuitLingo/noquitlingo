import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { transform } from "esbuild";

const preload = await readFile(
  new URL("../out/preload/index.js", import.meta.url),
  "utf8",
);
for (const [processStub, expected] of [
  [{ platform: "darwin" }, false],
  [{ platform: "darwin", argv: [] }, false],
  [
    { platform: "darwin", argv: ["--lumoralingo-linked-dictionaries=0"] },
    false,
  ],
  [{ platform: "darwin", argv: ["--lumoralingo-linked-dictionaries=1"] }, true],
]) {
  let api;
  const calls = [];
  runInNewContext(preload, {
    process: processStub, // Sandboxed preload has no process.env.
    require(name) {
      assert.equal(
        name,
        "electron",
        "sandbox preload must not load workspace runtime modules",
      );
      return {
        contextBridge: {
          exposeInMainWorld(_name, value) {
            api = value;
          },
        },
        ipcRenderer: {
          invoke(channel, ...args) {
            calls.push({ channel, args });
            return Promise.resolve(null);
          },
        },
      };
    },
  });
  assert.equal(api.localDictionaries.available, expected);
  await api.localDictionaries.request({ operation: "catalog" });
  assert.equal(calls[0].channel, "desktop:local-dictionaries:request");
}
const main = await readFile(
  new URL("../src/main/index.ts", import.meta.url),
  "utf8",
);
assert(
  main.indexOf("localDictionaryCatalog = registerLocalDictionaryIpc({") >
    main.indexOf("app.whenReady().then(async () => {"),
  "session-backed dictionary protocol registration must follow app readiness",
);
assert(
  main.includes("additionalArguments: localDictionariesEnabled()"),
  "main supplies trusted preload capability from native admission",
);
const gateSource = await readFile(
  new URL("../src/main/localDictionaries/runtimeGate.ts", import.meta.url),
  "utf8",
);
const { code: gateCode } = await transform(gateSource, {
  loader: "ts",
  format: "cjs",
});
const supportedVersions = { electron: "44.7.0", chrome: "152.0.7977.130" };
for (const [overrides, available, runtime] of [
  [{}, true, true],
  [
    {
      env: {
        LUMORALINGO_LINKED_DICTIONARIES_EXPERIMENTAL: "1",
        LUMORALINGO_DICTIONARY_RUNTIME_EXPERIMENTAL: "1",
      },
    },
    true,
    true,
  ],
  [
    { env: { LUMORALINGO_LINKED_DICTIONARIES_EXPERIMENTAL: "0" } },
    false,
    false,
  ],
  [{ env: { LUMORALINGO_DICTIONARY_RUNTIME_EXPERIMENTAL: "0" } }, true, false],
  [{ mas: true }, false, false],
  [{ versions: { ...supportedVersions, electron: "44.7.1" } }, true, false],
  [
    { versions: { ...supportedVersions, chrome: "152.0.7977.131" } },
    true,
    false,
  ],
]) {
  const module = { exports: {} };
  runInNewContext(gateCode, {
    module,
    process: { env: {}, versions: supportedVersions, ...overrides },
  });
  assert.equal(
    module.exports.localDictionariesEnabled(),
    available,
    JSON.stringify(overrides),
  );
  assert.equal(
    module.exports.dictionaryRuntimeEnabled(),
    runtime,
    JSON.stringify(overrides),
  );
}
console.log("Linked dictionary sandbox/bootstrap contracts passed.");
