import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  rm,
  chmod,
  symlink,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  DesktopDictionaryCatalog,
  scanDictionaryRoot,
  scopedFile,
} from "../out/main/localDictionaryCatalog.js";
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const core = join(repo, "packages/native/mdict-reader/target/release");
const suffix = process.platform === "win32" ? ".exe" : "";
const temp = await mkdtemp(join(tmpdir(), "lumora-dictionary-catalog-"));
const originals = join(temp, "originals");
const app = join(temp, "app");
let catalog;
try {
  await mkdir(originals);
  await mkdir(app);
  assert.equal(
    spawnSync(join(core, "mdict-fixture" + suffix), [originals]).status,
    0,
  );
  const before = await Promise.all(
    ["example.mdx", "example.mdd", "example.css"].map((f) =>
      readFile(join(originals, f)),
    ),
  );
  if (process.platform !== "win32") await chmod(originals, 0o555);
  catalog = new DesktopDictionaryCatalog(
    app,
    join(core, "mdict-host" + suffix),
    true,
    async () => originals,
  );
  const request = async (r) => {
    const response = await catalog.request(r);
    assert.equal(response.status, "ok", JSON.stringify(response));
    return response.data;
  };
  const linked = await request({ operation: "link", requestId: "link-1" });
  assert.equal(linked.sources.length, 1);
  assert.equal(linked.sources[0].enabled, false);
  assert.equal(linked.sources[0].status, "ready");
  assert.ok(
    !JSON.stringify(linked).includes(originals),
    "locators never cross the UI bridge",
  );
  const source = linked.sources[0];
  assert.equal(
    source.resourcesConfigured,
    false,
    "discovery does not grant neighboring resources",
  );
  await request({
    operation: "resources-assign",
    installationId: source.installationId,
    grantRevision: "unconfigured",
    assignments: [
      { kind: "file", path: "example.mdd" },
      { kind: "file", path: "example.css" },
    ],
    requestId: "assign-initial",
  });
  await request({
    operation: "enabled",
    installationId: source.installationId,
    enabled: true,
  });
  await new Promise((resolve, reject) => {
    const ready = () => {
      const prepared = catalog
        .snapshot()
        .sources.find((s) => s.installationId === source.installationId);
      if (prepared?.status === "error" || prepared?.status === "unsupported") {
        clearTimeout(timer);
        unsubscribe();
        reject(new Error(prepared.code));
      } else if (
        prepared?.status === "ready" &&
        Number(prepared.indexBytes) > 0
      ) {
        clearTimeout(timer);
        unsubscribe();
        resolve();
      }
    };
    const timer = setTimeout(() => {
      unsubscribe();
      reject(new Error("automatic preparation timed out"));
    }, 5000);
    const unsubscribe = catalog.subscribe(ready);
    ready();
  });
  assert.ok(
    Number(catalog.snapshot().sources[0].indexBytes) > 0,
    "enabling prepares a source without a manual build request",
  );
  const lookup = (query, offset = 0) =>
    request({
      operation: "lookup",
      installationId: source.installationId,
      query,
      offset,
      requestId: randomUUID(),
    });
  const document = (p) =>
    request({
      operation: "document",
      installationId: source.installationId,
      revision: p.revision,
      documentId: p.body.documents[0].documentId,
      requestId: "document-1",
    });
  for (const [term, expected] of [
    ["A", "Capital letter A"],
    ["a", "Small letter a"],
    ["US", "United States"],
    ["us", "Pronoun us"],
  ])
    assert.ok((await document(await lookup(term))).text.includes(expected));
  const duplicate = await lookup("dup");
  assert.equal(duplicate.body.total, 2);
  assert.notEqual(
    duplicate.body.documents[0].documentId,
    duplicate.body.documents[1].documentId,
  );
  assert.equal((await lookup("definite miss")).status, "not-found");
  await request({
    operation: "rebuild",
    installationId: source.installationId,
    requestId: "index-1",
  });
  assert.ok(Number(catalog.snapshot().sources[0].indexBytes) > 0);
  assert.ok(
    (await document(await lookup("redirect"))).text.includes("United States"),
  );
  await catalog.close();
  catalog = new DesktopDictionaryCatalog(
    app,
    join(core, "mdict-host" + suffix),
    true,
    async () => originals,
  );
  const reopened = await request({ operation: "catalog" });
  assert.equal(reopened.sources[0].installationId, source.installationId);
  assert.equal(reopened.sources[0].enabled, true);
  assert.equal(
    (await lookup("unseen")).status,
    "found",
    "backend-independent cold unseen lookup",
  );
  await request({
    operation: "enabled",
    installationId: source.installationId,
    enabled: false,
  });
  await catalog.close();
  const catalogPath = join(app, "catalog.json");
  const stored = JSON.parse(await readFile(catalogPath, "utf8"));
  await writeFile(
    catalogPath,
    JSON.stringify({ ...stored, unusedMetadata: "ignored" }),
  );
  catalog = new DesktopDictionaryCatalog(
    app,
    join(core, "mdict-host" + suffix),
    true,
    async () => originals,
  );
  const disabled = await request({ operation: "catalog" });
  assert.equal(disabled.sources[0].installationId, source.installationId);
  assert.equal(
    disabled.sources[0].enabled,
    false,
    "reload preserves deliberate disabled choice",
  );
  await request({
    operation: "enabled",
    installationId: source.installationId,
    enabled: true,
  });
  assert.deepEqual(
    Object.keys(JSON.parse(await readFile(catalogPath, "utf8"))).sort(),
    ["folders", "sources", "version"],
    "persistence emits only the current catalog schema",
  );
  const page = await lookup("apple");
  const image = await catalog.resource(
    source.installationId,
    page.revision,
    "img/test.gif",
    new AbortController().signal,
  );
  assert.equal(image.subarray(0, 6).toString(), "GIF89a");
  const speex = await catalog.resource(
    source.installationId,
    page.revision,
    "audio/test.spx",
    new AbortController().signal,
  );
  assert.equal(speex.subarray(0, 4).toString(), "RIFF");
  assert.equal(speex.subarray(8, 12).toString(), "WAVE");
  assert.equal(speex.readUInt32LE(24), 32000);
  assert.equal(speex.readUInt16LE(22), 2);
  if (process.platform !== "win32") await chmod(originals, 0o755);
  await mkdir(join(originals, "shared"));
  await writeFile(join(originals, "A.js"), "window.dictionaryA = true;");
  await writeFile(join(originals, "B.ini"), "PRIVATE_B");
  const listing = await request({
    operation: "resources-list",
    installationId: source.installationId,
    directory: "",
    offset: 0,
    requestId: "list-resources",
  });
  assert.ok(listing.entries.some((e) => e.path === "A.js"));
  const indexBeforeGrant = catalog.snapshot().sources[0].indexBytes;
  const oldGrantView = await lookup("US");
  const assigned = await request({
    operation: "resources-assign",
    installationId: source.installationId,
    grantRevision: listing.grantRevision,
    assignments: [
      ...listing.assignments,
      { kind: "file", path: "A.js" },
      { kind: "directory", path: "shared" },
    ],
    requestId: "assign-files",
  });
  assert.equal(
    assigned.sources[0].indexBytes,
    indexBeforeGrant,
    "grant changes preserve the valid MDX index",
  );
  await assert.rejects(
    () =>
      catalog.resource(
        source.installationId,
        oldGrantView.revision,
        "img/test.gif",
        new AbortController().signal,
      ),
    /source-changed/,
  );
  const grantedView = await lookup("US");
  assert.equal(
    (
      await catalog.resource(
        source.installationId,
        grantedView.revision,
        "A.js",
        new AbortController().signal,
      )
    ).toString(),
    "window.dictionaryA = true;",
  );
  await assert.rejects(
    () =>
      catalog.resource(
        source.installationId,
        grantedView.revision,
        "B.ini",
        new AbortController().signal,
      ),
    /resource-missing/,
  );
  await writeFile(join(originals, "shared", "future.json"), '{"new":true}');
  assert.equal(
    (
      await catalog.resource(
        source.installationId,
        grantedView.revision,
        "shared/future.json",
        new AbortController().signal,
      )
    ).toString(),
    '{"new":true}',
    "directory grants include future children",
  );
  const removed = await request({
    operation: "resources-assign",
    installationId: source.installationId,
    grantRevision: assigned.sources[0].resourceGrantRevision,
    assignments: listing.assignments,
    requestId: "revoke-files",
  });
  assert.notEqual(
    removed.sources[0].resourceGrantRevision,
    assigned.sources[0].resourceGrantRevision,
  );
  const afterRemoval = await lookup("US");
  await assert.rejects(
    () =>
      catalog.resource(
        source.installationId,
        afterRemoval.revision,
        "A.js",
        new AbortController().signal,
      ),
    /resource-missing/,
  );
  const staleGrant = await catalog.request({
    operation: "resources-assign",
    installationId: source.installationId,
    grantRevision: listing.grantRevision,
    assignments: [],
    requestId: "stale-grant",
  });
  assert.deepEqual(staleGrant, { status: "error", code: "source-changed" });
  const stale = await lookup("US");
  await writeFile(
    join(originals, "example.css"),
    before[2].toString() + " p{margin:1em}",
  );
  const staleResponse = await catalog.request({
    operation: "document",
    installationId: source.installationId,
    revision: stale.revision,
    documentId: stale.body.documents[0].documentId,
    requestId: "old-document",
  });
  assert.equal(staleResponse.status, "error");
  assert.equal(staleResponse.code, "source-changed");
  assert.equal(
    (await lookup("US")).status,
    "found",
    "optional resource replacement retains usable MDX text",
  );
  await writeFile(join(originals, "example.css"), before[2]);
  const cancelled = new AbortController();
  cancelled.abort();
  await assert.rejects(scanDictionaryRoot(originals, cancelled.signal));
  await assert.rejects(scopedFile(originals, "../outside"));
  if (process.platform !== "win32") {
    await chmod(originals, 0o755);
    await symlink(app, join(originals, "escape"));
    await assert.rejects(scopedFile(originals, "escape/catalog.json"));
    await rm(join(originals, "escape"));
    await chmod(originals, 0o555);
  }
  const invalid = await catalog.request({
    operation: "lookup",
    installationId: source.installationId,
    query: "US",
    offset: 0,
    requestId: "invalid",
    path: "/etc/passwd",
  });
  assert.equal(invalid.status, "error");
  await request({ operation: "unlink", folderId: linked.folders[0].folderId });
  assert.equal(catalog.snapshot().sources.length, 0);
  for (const [i, name] of [
    "example.mdx",
    "example.mdd",
    "example.css",
  ].entries())
    assert.deepEqual(
      await readFile(join(originals, name)),
      before[i],
      "original bytes survive unlink",
    );
  console.log(
    "PASS desktop original-file catalog, read-only root, restart/index, exact-case/duplicates, optional replacement, scoped resources, cancellation, unlink and byte integrity",
  );
} finally {
  await catalog?.close();
  if (process.platform !== "win32")
    await chmod(originals, 0o755).catch(() => undefined);
  await rm(temp, { recursive: true, force: true });
}
