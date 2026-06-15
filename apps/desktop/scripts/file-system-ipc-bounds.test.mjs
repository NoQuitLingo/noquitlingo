import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";
import assert from "node:assert/strict";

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
