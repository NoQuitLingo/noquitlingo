import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const require = createRequire(import.meta.url);

test("Electron and Jest keep their glob APIs and honor exclusions under a literal root", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "glob-compat-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const root = join(dir, "source{1,2}");
  await mkdir(root);
  await writeFile(join(root, "keep.js"), "keep");
  await writeFile(join(root, "skip.js"), "skip");

  const options = { root, cwd: root, ignore: ["/skip.js"] };
  const asar = createRequire(require.resolve("@electron/asar"))("glob");
  const jest = createRequire(require.resolve("jest-runtime"))("glob");
  const matches = await promisify(asar.glob)("/*.js", options);
  assert.deepEqual(
    matches.map((file) => basename(file)),
    ["keep.js"],
  );
  assert.deepEqual(jest.sync("/*.js", options), matches);
});
