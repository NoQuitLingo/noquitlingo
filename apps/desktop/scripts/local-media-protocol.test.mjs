import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { Readable } from "node:stream";
import { runInNewContext } from "node:vm";
import ts from "typescript";

// Execute the production token registry and handler. Only Electron and disk I/O
// are replaced; range parsing, streaming, URL parsing and Response are real.
const bytes = Buffer.from("0123456789");
let handler;
let allowed = true;
let isFile = true;
let statError = false;
let stats = 0;
let streams = 0;
let token = 0;
const schemes = [];
const api = {};
runInNewContext(
  ts.transpileModule(
    readFileSync(
      resolve(import.meta.dirname, "../src/main/localMediaProtocol.ts"),
      "utf8",
    ),
    {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
      },
    },
  ).outputText,
  {
    exports: api,
    URL,
    Response,
    require(name) {
      switch (name) {
        case "electron":
          return {
            protocol: {
              handle: (scheme, callback) => {
                assert.equal(scheme, "lumoralingo-media");
                handler = callback;
              },
              registerSchemesAsPrivileged: (values) => schemes.push(...values),
            },
          };
        case "node:crypto":
          return { randomUUID: () => `token-${++token}` };
        case "node:fs":
          return {
            createReadStream: (_path, { start, end }) => {
              streams++;
              return Readable.from([bytes.subarray(start, end + 1)]);
            },
          };
        case "node:fs/promises":
          return {
            stat: async () => {
              stats++;
              if (statError) throw new Error("unavailable");
              return { size: bytes.length, isFile: () => isFile };
            },
          };
        case "node:path":
          return { basename: (path) => path.split("/").at(-1) };
        case "node:stream":
          return { Readable };
        case "./mediaCacheProtocol":
          return { CACHED_COVER_PROTOCOL_SCHEME: "cover-fixture" };
        case "./audiobookDownloadIpc":
          return { AUDIOBOOK_DOWNLOAD_PROTOCOL_SCHEME: "audiobook-fixture" };
        default:
          throw new Error(`Unexpected dependency: ${name}`);
      }
    },
  },
);
api.registerLocalMediaProtocolScheme();
api.registerLocalMediaProtocolScheme();
assert.equal(
  schemes.filter((item) => item.scheme === "lumoralingo-media").length,
  1,
);
assert.equal(
  schemes.find((item) => item.scheme === "lumoralingo-media").privileges.stream,
  true,
);
api.registerLocalMediaProtocolHandler({
  isDesktopPathAllowed: () => allowed,
  logDesktop: () => {},
});
const issue = (path = "/approved/my audio.mp3") =>
  api.createDesktopLocalMediaUrl(path, () => allowed);
const request = (url, method = "GET", range) =>
  handler({ url, method, headers: new Headers(range ? { Range: range } : {}) });
const url = await issue();
assert.ok(url.endsWith("my%20audio.mp3"));
const full = await request(url);
assert.equal(full.status, 200);
assert.equal(await full.text(), "0123456789");
for (const [key, value] of Object.entries({
  "Content-Length": "10",
  "Content-Type": "audio/mpeg",
  "Accept-Ranges": "bytes",
  "Cache-Control": "no-store",
}))
  assert.equal(full.headers.get(key), value);
const streamCount = streams;
const head = await request(url, "HEAD");
assert.equal(head.status, 200);
assert.equal(await head.text(), "");
assert.equal(head.headers.get("Content-Length"), "10");
assert.equal(streams, streamCount, "HEAD must not read file bytes");
for (const [range, body, contentRange] of [
  ["bytes=2-5", "2345", "bytes 2-5/10"],
  ["bytes=7-", "789", "bytes 7-9/10"],
  ["bytes=-3", "789", "bytes 7-9/10"],
  ["bytes=8-99", "89", "bytes 8-9/10"],
]) {
  const response = await request(url, "GET", range);
  assert.equal(response.status, 206);
  assert.equal(await response.text(), body);
  assert.equal(response.headers.get("Content-Length"), String(body.length));
  assert.equal(response.headers.get("Content-Range"), contentRange);
}
const rangedHead = await request(url, "HEAD", "bytes=2-5");
assert.equal(rangedHead.status, 206);
assert.equal(rangedHead.headers.get("Content-Range"), "bytes 2-5/10");
assert.equal(await rangedHead.text(), "");
for (const range of [
  "bytes=10-",
  "bytes=5-2",
  "bytes=-0",
  "bytes=-",
  "bytes=1-2,4-5",
  "items=1-2",
]) {
  const before = streams;
  const response = await request(url, "GET", range);
  assert.equal(response.status, 416, range);
  assert.equal(response.headers.get("Content-Range"), "bytes */10");
  assert.equal(await response.text(), "");
  assert.equal(streams, before);
}
for (const invalid of [
  "not a URL",
  "lumoralingo-media://local-audio/%ZZ",
  url.replace("local-audio", "other"),
  url.replace("lumoralingo-media:", "https:"),
  "lumoralingo-media://local-audio/unknown/audio.mp3",
]) {
  const before = stats;
  assert.equal((await request(invalid)).status, 404);
  assert.equal(stats, before, "Unrecognized capabilities must not reach disk");
}
allowed = false;
assert.equal(await issue(), null);
assert.equal((await request(url)).status, 404);
allowed = true;
assert.equal(
  (await request(url)).status,
  404,
  "Revoked tokens must not resurrect",
);
assert.equal(await issue("/approved/not-audio.txt"), null);
isFile = false;
assert.equal(await issue(), null);
isFile = true;
const removed = await issue();
isFile = false;
assert.equal((await request(removed)).status, 404);
isFile = true;
assert.equal((await request(removed)).status, 404);
const transient = await issue();
statError = true;
assert.equal(await issue(), null);
assert.equal((await request(transient)).status, 404);
statError = false;
assert.equal(
  (await request(transient)).status,
  200,
  "Temporary I/O failure must not revoke a valid token",
);
const oldest = await issue();
let newest;
for (let index = 0; index < 128; index++) newest = await issue();
assert.equal(
  (await request(oldest)).status,
  404,
  "The capability registry must be bounded",
);
assert.equal(
  (await request(newest)).status,
  200,
  "Eviction must retain newer capabilities",
);
process.stdout.write("Desktop local media handler contracts passed.\n");
