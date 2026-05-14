import assert from "node:assert/strict";
import { join } from "node:path";

import { buildManagedBackendContentEnv } from "../out/main/managedBackendEnv.js";

const root = "C:\\content\\nce-content-download-local";

const env = buildManagedBackendContentEnv({ EXISTING_VALUE: "kept" }, root);

assert.equal(env.EXISTING_VALUE, "kept");
assert.equal(env.CONTENT_DOWNLOAD_DIR, root);
assert.equal(env.LOCAL_RESOURCES_DIR, root);
assert.equal(env.LOCAL_EPUB_LIBRARY_DIR, join(root, "epub"));
assert.equal(env.LOCAL_COMIC_LIBRARY_DIR, join(root, "comics"));
assert.equal(env.LOCAL_AUDIOBOOK_LIBRARY_DIR, join(root, "audiobooks"));
assert.equal(
  env.LOCAL_CONVERTED_EPUB_DIR,
  join(root, ".lumoralingo", "converted-epub"),
);

const emptyEnv = buildManagedBackendContentEnv(
  { CONTENT_DOWNLOAD_DIR: "from-parent" },
  " ",
);
assert.equal(emptyEnv.CONTENT_DOWNLOAD_DIR, "from-parent");
