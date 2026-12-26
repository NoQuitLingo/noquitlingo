import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as files from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { Readable } from "node:stream";
import test from "node:test";
import { loadDesktopTs } from "./test-helpers/typescript-runtime.mjs";

async function fixture(t, fetch, statfs = files.statfs) {
  const directory = await files.mkdtemp(path.join(tmpdir(), "podcast-models-"));
  t.after(() => files.rm(directory, { recursive: true, force: true }));
  const { PodcastModels, modelCatalog } = loadDesktopTs(
    "main/podcastTranscription/models.ts",
    {
      "node:crypto": crypto,
      "node:fs": fs,
      "node:fs/promises": { ...files, statfs },
      "node:path": path,
    },
    { URL, fetch },
  );
  // Substitute the three bytes "abc" only in this test's isolated module.
  Object.assign(modelCatalog.nano, {
    bytes: 3,
    sha256: "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
  });
  return { directory, models: new PodcastModels(directory) };
}

const signal = new AbortController().signal;

test("only explicit installs fetch, follow anonymous HF redirects and publish verified files", async (t) => {
  const cdn = "https://us.aws.cdn.hf.co/asset?signature=fixture";
  const requests = [];
  const { models } = await fixture(t, async (url, options) => {
    requests.push(url);
    assert.equal(options.redirect, "manual");
    assert.equal(options.credentials, "omit");
    assert.deepEqual(Object.keys(options.headers), ["Accept-Encoding"]);
    if (requests.length === 1) return Response.redirect(cdn);
    return new Response(Readable.from([Buffer.from("a"), Buffer.from("bc")]));
  });
  assert.equal((await models.status())[0].installed, false);
  await assert.rejects(models.verifiedPath("nano", signal));
  assert.equal(requests.length, 0);
  const progress = [];
  await models.install("nano", signal, (received) => progress.push(received));
  assert.match(
    requests[0],
    /^https:\/\/huggingface\.co\/.+\/resolve\/[a-f0-9]{40}\//,
  );
  assert.equal(requests[1], cdn);
  assert.deepEqual(progress, [1, 3]);
  assert.equal((await models.status())[0].installed, true);
  const file = await models.verifiedPath("nano", signal);
  await files.writeFile(file, "abd");
  await assert.rejects(models.verifiedPath("nano", signal));
  assert.equal((await models.status())[0].installed, false);
  await models.remove("nano");
  await assert.rejects(files.stat(file), { code: "ENOENT" });
  assert.equal(requests.length, 2);
});

test("invalid transfers and cancellation leave a working model and no partials", async (t) => {
  let response;
  const { directory, models } = await fixture(t, async () => response);
  const installed = path.join(directory, "nano.gguf");
  await files.writeFile(installed, "abc");
  const original = await files.stat(installed, { bigint: true });
  for (response of [
    new Response("abc", { status: 206 }),
    new Response("abc", { headers: { "Content-Length": "4" } }),
    new Response("abcd"),
    new Response("ab"),
    new Response("abd"),
  ]) {
    await assert.rejects(models.install("nano", signal, () => {}));
  }
  const controller = new AbortController();
  response = new Response("abc");
  await assert.rejects(
    models.install("nano", controller.signal, () => controller.abort()),
    { name: "AbortError" },
  );
  await models.verifiedPath("nano", signal);
  assert.equal(
    (await files.stat(installed, { bigint: true })).ino,
    original.ino,
  );
  assert.deepEqual(await files.readdir(directory), ["nano.gguf"]);
});

test("redirects cannot downgrade TLS, inject credentials or leave the pinned hosts", async (t) => {
  let location;
  let requests = 0;
  const { models } = await fixture(t, async () => {
    requests++;
    return Response.redirect(location);
  });
  for (location of [
    "http://huggingface.co/file",
    "https://user@huggingface.co/file",
    "https://huggingface.co:8443/file",
    "https://us.aws.cdn.hf.co.example.com/file",
  ]) {
    requests = 0;
    await assert.rejects(models.install("nano", signal, () => {}));
    assert.equal(requests, 1);
  }
});

test("rejects paths and insufficient disk space before downloading", async (t) => {
  const { directory, models } = await fixture(t, assert.fail, async () => ({
    bavail: 0,
    bsize: 4096,
  }));
  await assert.rejects(models.remove("../nano"), /Invalid model ID/);
  await assert.rejects(
    models.install("nano", signal, () => {}),
    /disk space/,
  );
  assert.deepEqual(await files.readdir(directory), []);
});
