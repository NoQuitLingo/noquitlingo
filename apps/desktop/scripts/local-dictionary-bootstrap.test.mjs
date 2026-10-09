import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";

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
  main.includes(
    'process.env.LUMORALINGO_LINKED_DICTIONARIES_EXPERIMENTAL === "1" &&',
  ) && main.includes("!process.mas"),
  "main owns experimental/MAS capability admission",
);
console.log("Linked dictionary sandbox/bootstrap contracts passed.");
