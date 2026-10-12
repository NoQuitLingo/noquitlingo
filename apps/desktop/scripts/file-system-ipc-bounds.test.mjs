import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve, win32 } from "node:path";
import assert from "node:assert/strict";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import {
  loadDesktopTs,
  loadIpcChannels,
} from "./test-helpers/typescript-runtime.mjs";

const IPC_CHANNELS = loadIpcChannels();
const fileDialogUtils = loadDesktopTs("main/fileDialogUtils.ts", {
  "node:fs": { existsSync: () => false },
  "node:path": win32,
});

const here = dirname(fileURLToPath(import.meta.url));
const sourcePath = resolve(here, "../src/main/fileSystemIpc.ts");
const source = readFileSync(sourcePath, "utf8");

// Exercise the real registered handler without launching Electron or touching
// user files. Unknown/denied and confirmed missing are different outcomes.
const handlers = new Map();
let allowed = true;
let statCalls = 0;
let readCalls = 0;
let fileSize = 4096;
let isFile = true;
let fileExists = true;
let statError;
let unlinkCalls = 0;
let trusted = true;
let deniedPath;
let directoryNames = [];
let readdirError;
let readdirCalls = 0;
const missingNames = new Set();
const statErrorsByName = new Map();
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
          dialog: {
            showOpenDialog: async () => ({
              canceled: false,
              filePaths: ["D:/outside/selected.mp3"],
            }),
          },
        };
      if (name === "node:fs/promises")
        return {
          readFile: async (_path, encoding) => {
            readCalls++;
            return encoding === "utf8" ? "audio" : Buffer.from("audio");
          },
          unlink: async () => {
            unlinkCalls += 1;
          },
          readdir: async () => {
            readdirCalls += 1;
            if (readdirError)
              throw Object.assign(new Error("fixture"), { code: readdirError });
            return directoryNames.map((name) => ({
              name,
              isDirectory: () => false,
            }));
          },
          stat: async (path) => {
            statCalls += 1;
            if (missingNames.has(win32.basename(path)))
              throw Object.assign(new Error("gone"), { code: "ENOENT" });
            const code = statErrorsByName.get(win32.basename(path));
            if (code) throw Object.assign(new Error("fixture"), { code });
            if (statError)
              throw Object.assign(new Error("fixture"), { code: statError });
            return {
              isDirectory: () => false,
              isFile: () => isFile,
              size: fileSize,
              mtimeMs: 10,
            };
          },
        };
      if (name === "node:path") return win32;
      if (name === "node:fs") return { existsSync: () => fileExists };
      if (name === "../shared/ipc") return { IPC_CHANNELS };
      if (name === "./fileDialogUtils") return fileDialogUtils;
      return {};
    },
  },
);
exports.registerFileSystemIpcHandlers({
  getMainWindow: () => null,
  assertTrustedIpcSender: () => {
    if (!trusted) throw new Error("untrusted sender");
  },
  isDesktopPathAllowed: (path) => allowed && path !== deniedPath,
  logDesktop: () => {},
});
const statPath = handlers.get(IPC_CHANNELS.statPath);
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

const deletePath = handlers.get(IPC_CHANNELS.deletePath);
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

const listPage = handlers.get(IPC_CHANNELS.listDirectoryPage);
const directory = "D:/approved/clips";
const names = Array.from(
  { length: 2005 },
  (_, index) => `clip-${String(index).padStart(4, "0")}.m4a`,
);
directoryNames = [...names].reverse();
statCalls = 0;
const first = await listPage({}, directory);
assert.equal(first.status, "partial");
assert.equal(first.entries.length, 2000);
assert.equal(statCalls, 2000, "Only one page is statted");
assert.equal(first.nextCursor, names[1999]);
assert.deepEqual(
  Array.from(first.entries, (entry) => entry.name),
  names.slice(0, 2000),
);
// Remove the entire scanned page: an offset would now skip the five survivors.
directoryNames = names.slice(2000).reverse();
const second = await listPage({}, directory, first.nextCursor);
assert.equal(second.status, "complete");
assert.equal(second.nextCursor, null);
assert.deepEqual(
  Array.from(second.entries, (entry) => entry.name),
  names.slice(2000),
);
assert.equal(
  Array.isArray(await handlers.get(IPC_CHANNELS.listDirectory)({}, directory)),
  true,
);

directoryNames = names.slice(0, 2000);
assert.equal(
  (await listPage({}, directory)).status,
  "complete",
  "Exactly one page needs no continuation",
);

// Cursor advances over scanned names even if the last item vanished before stat.
directoryNames = [...names];
missingNames.add(names[1999]);
const vanished = await listPage({}, directory);
assert.equal(vanished.status, "partial");
assert.equal(vanished.entries.length, 1999);
assert.equal(vanished.nextCursor, names[1999]);
missingNames.clear();
directoryNames = ["é.m4a", "Z.m4a", "a.m4a", "😀.m4a", ".m4a"];
assert.deepEqual(
  Array.from((await listPage({}, directory)).entries, (entry) => entry.name),
  ["Z.m4a", "a.m4a", "é.m4a", "😀.m4a", ".m4a"],
);

readdirError = "ENOENT";
const absent = await listPage({}, directory);
assert.equal(absent.status, "complete");
assert.equal(absent.entries.length, 0);
assert.equal(absent.nextCursor, null);
for (const code of ["EACCES", "EPERM", "EIO", "EBUSY", "ENOTDIR"]) {
  readdirError = code;
  const failed = await listPage({}, directory);
  assert.equal(failed.status, "unavailable", code);
  assert.equal(failed.entries.length, 0);
  assert.equal(failed.nextCursor, null);
}
readdirError = undefined;
directoryNames = ["audio.m4a"];
for (const code of ["EACCES", "EPERM", "EIO", "ENOTDIR"]) {
  statError = code;
  const failed = await listPage({}, directory);
  assert.equal(failed.status, "unavailable", code);
  assert.equal(failed.entries.length, 0);
}
statError = "ENOENT";
assert.equal((await listPage({}, directory)).status, "complete");
assert.equal((await listPage({}, directory)).entries.length, 0);
statError = undefined;
directoryNames = ["a.m4a", "b.m4a"];
statErrorsByName.set("b.m4a", "EIO");
const failedAfterSuccess = await listPage({}, directory);
assert.equal(failedAfterSuccess.status, "unavailable");
assert.equal(
  failedAfterSuccess.entries.length,
  0,
  "Discard successful stats when a later stat fails",
);
statErrorsByName.clear();
directoryNames = ["audio.m4a"];

const readsBeforeDenied = readdirCalls;
const statsBeforeDenied = statCalls;
allowed = false;
assert.equal((await listPage({}, directory)).status, "unavailable");
allowed = true;
for (const after of [
  "",
  ".",
  "..",
  "../audio",
  "nested/audio",
  "nested\\audio",
  "nul\0name",
  "x".repeat(256),
  42,
  null,
])
  assert.equal((await listPage({}, directory, after)).status, "unavailable");
assert.equal((await listPage({}, "relative/clips")).status, "unavailable");
assert.equal(readdirCalls, readsBeforeDenied);
assert.equal(statCalls, statsBeforeDenied);
deniedPath = win32.join(directory, "audio.m4a");
assert.equal((await listPage({}, directory)).status, "unavailable");
assert.equal(
  statCalls,
  statsBeforeDenied,
  "Denied children must not reach stat",
);
deniedPath = undefined;
trusted = false;
const readsBeforeUntrusted = readdirCalls;
await assert.rejects(listPage({}, directory), /untrusted sender/);
assert.equal(readdirCalls, readsBeforeUntrusted);
trusted = true;

// Reads accept the documented limit, but fail closed without byte I/O above
// it, for non-files, failed stats, denied paths and untrusted senders. Native
// file selection grants path access, not an exemption from the size limit.
const readText = handlers.get(IPC_CHANNELS.readTextFile);
const readBinary = handlers.get(IPC_CHANNELS.readBinaryFile);
const pick = handlers.get(IPC_CHANNELS.pickFileFromDialog);
fileSize = 100 * 1024 * 1024;
assert.equal(await readText({}, "D:/approved/file.txt"), "audio");
assert.equal(
  (await readBinary({}, "D:/approved/audio.mp3")).dataBase64,
  Buffer.from("audio").toString("base64"),
);
assert.equal((await pick({}, {})).fileName, "selected.mp3");
const readsAtLimit = readCalls;
fileSize++;
assert.equal(await readText({}, "D:/approved/file.txt"), null);
assert.equal(await readBinary({}, "D:/approved/audio.mp3"), null);
assert.equal(await pick({}, {}), null);
fileSize = 4096;
isFile = false;
assert.equal(await readText({}, "D:/approved/file.txt"), null);
isFile = true;
statError = "EACCES";
assert.equal(await readBinary({}, "D:/approved/audio.mp3"), null);
statError = undefined;
allowed = false;
assert.equal(await readText({}, "D:/denied/file.txt"), null);
allowed = true;
trusted = false;
await assert.rejects(
  readBinary({}, "D:/approved/audio.mp3"),
  /untrusted sender/,
);
trusted = true;
assert.equal(readCalls, readsAtLimit);
allowed = false;
assert.equal(
  (await pick({}, {})).fileName,
  "selected.mp3",
  "An explicit dialog selection grants scoped access",
);
allowed = true;

// Exercise preload's new capability as well: malformed IPC must fail closed.
let desktopApi;
let ipcResult;
let ipcFails = false;
const preloadSource = readFileSync(
  resolve(here, "../src/preload/index.ts"),
  "utf8",
);
runInNewContext(
  ts.transpileModule(preloadSource, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText,
  {
    exports: {},
    process: { platform: "win32" },
    require(name) {
      if (name === "electron")
        return {
          contextBridge: {
            exposeInMainWorld: (_name, api) => {
              desktopApi = api;
            },
          },
          ipcRenderer: {
            invoke: async () => {
              if (ipcFails) throw new Error("IPC unavailable");
              return ipcResult;
            },
          },
        };
      if (name === "../shared/mainIpcChannels")
        return { MAIN_IPC_CHANNELS: IPC_CHANNELS };
      return {};
    },
  },
);
for (const result of [
  [],
  null,
  {},
  { status: "complete", entries: [], nextCursor: "x" },
  { status: "partial", entries: [], nextCursor: null },
  { status: "complete", entries: [{}], nextCursor: null },
]) {
  ipcResult = result;
  assert.equal(
    (await desktopApi.listDirectoryPage(directory)).status,
    "unavailable",
  );
}
ipcResult = first;
assert.equal((await desktopApi.listDirectoryPage(directory)).status, "partial");
ipcResult = absent;
assert.equal(
  (await desktopApi.listDirectoryPage(directory)).status,
  "complete",
);
ipcFails = true;
assert.equal(
  (await desktopApi.listDirectoryPage(directory)).status,
  "unavailable",
);
