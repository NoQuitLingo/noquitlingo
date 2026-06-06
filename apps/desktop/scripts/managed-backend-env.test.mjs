import assert from "node:assert/strict";
import { buildManagedBackendContentEnv } from "../out/main/managedBackendEnv.js";

const root = "C:\\content\\nce-content-download-local";

const env = buildManagedBackendContentEnv({ EXISTING_VALUE: "kept" }, root);

assert.equal(env.EXISTING_VALUE, "kept");
assert.equal(env.CONTENT_ROOT, root);
for (const keyParts of [
  ["CONTENT", "DOWNLOAD", "DIR"],
  ["LOCAL", "RESOURCES", "DIR"],
  ["LOCAL", "EPUB", "LIBRARY", "DIR"],
  ["LOCAL", "COMIC", "LIBRARY", "DIR"],
  ["LOCAL", "AUDIOBOOK", "LIBRARY", "DIR"],
  ["LOCAL", "CONVERTED", "EPUB", "DIR"],
]) {
  assert.equal(env[keyParts.join("_")], undefined);
}

const emptyEnv = buildManagedBackendContentEnv(
  { CONTENT_ROOT: "from-parent" },
  " ",
);
assert.equal(emptyEnv.CONTENT_ROOT, "from-parent");

const bundledArchiveTool = "D:\\Program Files\\LumoraLingo\\archive-tools\\7z.exe";
const archiveToolEnv = buildManagedBackendContentEnv(
  { EXISTING_VALUE: "kept" },
  root,
  bundledArchiveTool,
);
assert.equal(archiveToolEnv.COMIC_ARCHIVE_BUNDLED_TOOL, bundledArchiveTool);
assert.equal(archiveToolEnv.COMIC_ARCHIVE_TOOL, undefined);

const existingArchiveEnv = buildManagedBackendContentEnv(
  {
    COMIC_ARCHIVE_TOOL: "D:\\Tools\\7z.exe",
    COMIC_ARCHIVE_BUNDLED_TOOL: "D:\\Existing\\7z.exe",
  },
  root,
  bundledArchiveTool,
);
assert.equal(existingArchiveEnv.COMIC_ARCHIVE_TOOL, "D:\\Tools\\7z.exe");
assert.equal(existingArchiveEnv.COMIC_ARCHIVE_BUNDLED_TOOL, "D:\\Existing\\7z.exe");

const blankArchiveEnv = buildManagedBackendContentEnv({}, root, " ");
assert.equal(blankArchiveEnv.COMIC_ARCHIVE_BUNDLED_TOOL, undefined);
