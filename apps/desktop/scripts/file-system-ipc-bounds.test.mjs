import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const here = dirname(fileURLToPath(import.meta.url));
const sourcePath = resolve(here, "../src/main/fileSystemIpc.ts");
const source = readFileSync(sourcePath, "utf8");

assert(
  !source.includes("const bytes = readFileSync(selectedPath);"),
  "pickFileFromDialog must not synchronously read the selected file",
);

assert(
  source.includes("isReadableFileWithinSize(selectedPath)"),
  "pickFileFromDialog must check the selected file size before reading",
);

assert(
  source.includes("MAX_LIST_DIRECTORY_ENTRIES"),
  "listDirectory must have an explicit entry bound",
);

assert(
  !source.includes("names.map(async (name)"),
  "listDirectory must not stat every directory entry with an unbounded Promise.all",
);

// Exercise the real registered handler without launching Electron or touching
// user files. Unknown/denied and confirmed missing are different outcomes.
const handlers = new Map();
let allowed = true;
let statCalls = 0;
let statError;
let unlinkCalls = 0;
const exports = {};
runInNewContext(
  ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText,
  {
    exports,
    require(name) {
      if (name === "electron")
        return {
          ipcMain: { handle: (key, handler) => handlers.set(key, handler) },
        };
      if (name === "node:fs/promises")
        return {
          unlink: async () => {
            unlinkCalls += 1;
          },
          stat: async () => {
            statCalls += 1;
            if (statError)
              throw Object.assign(new Error("fixture"), { code: statError });
            return { isDirectory: () => false, size: 4096, mtimeMs: 10 };
          },
        };
      if (name === "node:fs") return { existsSync: () => false };
      if (name === "../shared/ipc")
        return { IPC_CHANNELS: new Proxy({}, { get: (_, key) => key }) };
      return {};
    },
  },
);
exports.registerFileSystemIpcHandlers({
  getMainWindow: () => null,
  assertTrustedIpcSender: () => {},
  isDesktopPathAllowed: () => allowed,
  logDesktop: () => {},
});
const statPath = handlers.get("statPath");
allowed = false;
assert.equal(await statPath({}, "D:/unapproved/audio.mp3"), null);
assert.equal(statCalls, 0, "Denied paths must never reach filesystem I/O");
allowed = true;
for (const code of ["EACCES", "EPERM", "EIO", "EBUSY"]) {
  statError = code;
  assert.equal(await statPath({}, "D:/approved/audio.mp3"), null, code);
}
for (const code of ["ENOENT", "ENOTDIR"]) {
  statError = code;
  assert.equal(
    (await statPath({}, "D:/approved/missing.mp3")).exists,
    false,
    code,
  );
}
statError = undefined;
assert.equal((await statPath({}, "D:/approved/audio.mp3")).exists, true);

const deletePath = handlers.get("deletePath");
allowed = false;
assert.equal(await deletePath({}, "D:/denied/audio.mp3"), false);
allowed = true;
statError = "EACCES";
assert.equal(await deletePath({}, "D:/approved/audio.mp3"), false);
statError = "ENOENT";
assert.equal(await deletePath({}, "D:/approved/already-removed.mp3"), true);
assert.equal(unlinkCalls, 0);
statError = undefined;
assert.equal(await deletePath({}, "D:/approved/audio.mp3"), true);
assert.equal(unlinkCalls, 1);
