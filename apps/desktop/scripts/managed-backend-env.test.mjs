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
