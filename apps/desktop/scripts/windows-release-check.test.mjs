import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import * as fs from "node:fs";
import * as promises from "node:fs/promises";
import * as path from "node:path";
import test from "node:test";
import electronUpdater from "electron-updater";
import * as provider from "electron-updater/out/providers/Provider.js";
import { loadDesktopTs } from "./test-helpers/typescript-runtime.mjs";

const primary =
  "https://downloads.noquitlingo.com/windows/x64/preview/2.0.0-beta.2/";
const mirror =
  "https://github.com/NoQuitLingo/noquitlingo/releases/download/desktop-v2.0.0-beta.2/";
function artifact(name, bytes) {
  return {
    name,
    url: primary + name,
    fallback_url: mirror + name,
    size: Buffer.byteLength(bytes),
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    sha512: crypto.createHash("sha512").update(bytes).digest("base64"),
  };
}
const installer = artifact(
  "noquitlingo-desktop-2.0.0-beta.2-win-x64.exe",
  "installer",
);
const metadata = `version: 2.0.0-beta.2
path: ${installer.name}
sha512: ${installer.sha512}
files:
  - url: ${installer.name}
    size: ${installer.size}
    sha512: ${installer.sha512}
`;

function readFeed(fetch, approved = metadata) {
  const { readWindowsReleaseFeed } = loadDesktopTs(
    "main/windowsReleaseCheck.ts",
    {
      "node:crypto": crypto,
      "node:fs": fs,
      "node:fs/promises": promises,
      "node:path": path,
      "electron-updater": { default: electronUpdater },
      "electron-updater/out/providers/Provider.js": provider,
    },
    { AbortSignal, Buffer, URL, fetch },
  );
  return readWindowsReleaseFeed(
    {
      version: "2.0.0-beta.2",
      channel: "preview",
      build: null,
      installer,
      assets: [
        artifact("latest.yml", approved),
        artifact(installer.name + ".blockmap", "map"),
      ],
    },
    new AbortController().signal,
  );
}

test("a temporary outage retries just the approved version's anonymous GitHub feed", async () => {
  const requests = [];
  const feed = await readFeed(async (url, options) => {
    requests.push(url);
    assert.equal(options.credentials, "omit");
    assert.equal(options.redirect, "manual");
    return requests.length === 1
      ? new Response(null, { status: 503 })
      : new Response(metadata);
  });
  assert.deepEqual(requests, [primary + "latest.yml", mirror + "latest.yml"]);
  assert.equal(feed.files[0].url, installer.name);
});

test("access denial, corrupted bytes and a hashed feed naming a different EXE never fall back", async () => {
  const wrongTarget = metadata.replaceAll("win-x64", "win-x86");
  for (const [response, approved, error] of [
    [new Response(null, { status: 403 }), metadata, /denied/],
    [new Response(wrongTarget), metadata, /Invalid update file/],
    [new Response(wrongTarget), wrongTarget, /Feed does not match/],
  ]) {
    const requests = [];
    await assert.rejects(
      readFeed(async (url) => {
        requests.push(url);
        return response;
      }, approved),
      error,
    );
    assert.deepEqual(requests, [primary + "latest.yml"]);
  }
});
