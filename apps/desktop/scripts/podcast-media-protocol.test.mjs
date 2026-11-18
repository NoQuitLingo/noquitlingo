import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = await mkdtemp(join(tmpdir(), "podcast-media-contract-"));
try {
  const output = join(root, "protocol.mjs");
  await build({
    stdin: {
      contents: `export * from ${JSON.stringify(resolve(here, "../src/main/podcastMediaProtocol.ts"))}; export { AudiobookPublisherError } from ${JSON.stringify(resolve(here, "../src/main/audiobookPublisherTransport.ts"))};`,
      resolveDir: here,
      loader: "ts",
    },
    outfile: output,
    bundle: true,
    format: "esm",
    platform: "node",
    logLevel: "silent",
    plugins: [
      {
        name: "unused-electron-runtime",
        setup(context) {
          context.onResolve({ filter: /^electron$/ }, () => ({
            path: "electron",
            namespace: "fixture-electron",
          }));
          context.onLoad(
            { filter: /.*/, namespace: "fixture-electron" },
            () => ({
              loader: "js",
              contents: `
              export const net = { request() { throw new Error("Unexpected real publisher request"); } };
              export const session = { fromPartition() { throw new Error("Unexpected real publisher session"); } };
            `,
            }),
          );
        },
      },
    ],
  });
  const { PodcastMediaTransport, AudiobookPublisherError } = await import(
    pathToFileURL(output).href
  );
  const calls = [];
  let etag = '"variant-a"';
  const transport = new PodcastMediaTransport(
    () => undefined,
    async (url, signal, _network, range) => {
      calls.push({ url, signal, range });
      return {
        resolvedUrl: "https://cdn.example.test/selected.mp3",
        response: new Response(new Uint8Array([1, 2, 3, 4]), {
          status: 206,
          headers: {
            "Content-Range": "bytes 0-3/100",
            "Content-Length": "4",
            "Content-Type": "audio/mpeg",
            ETag: etag,
            "Set-Cookie": "must-not-leak",
          },
        }),
      };
    },
  );
  const url = transport.create(1, "https://publisher.example.test/episode.mp3");
  assert.match(url, /^lumoralingo-podcast:\/\/audio\/[a-f0-9-]+$/);
  assert.equal(transport.create(1, "file:///private"), null);
  assert.equal(
    transport.create(1, "http://publisher.example.test/audio"),
    null,
  );
  assert.equal(
    transport.create(1, "https://user:secret@example.test/audio"),
    null,
  );
  const request = () => new Request(url, { headers: { Range: "bytes=0-3" } });
  const first = await transport.respond(request());
  assert.equal(first.status, 206);
  assert.equal(first.headers.get("access-control-allow-origin"), "*");
  assert.equal(first.headers.get("set-cookie"), null);
  assert.deepEqual(
    new Uint8Array(await first.arrayBuffer()),
    new Uint8Array([1, 2, 3, 4]),
  );
  const next = await transport.respond(request());
  await next.arrayBuffer();
  assert.equal(calls[0].url, "https://publisher.example.test/episode.mp3");
  assert.equal(calls[1].url, "https://cdn.example.test/selected.mp3");
  assert.equal(calls[1].range, "bytes=0-3");
  transport.release(2, url);
  assert.equal(
    (await transport.respond(new Request(url, { method: "POST" }))).status,
    405,
  );
  assert.equal(
    (
      await transport.respond(
        new Request(url, { headers: { Range: "bytes=0-2,4-6" } }),
      )
    ).status,
    416,
  );
  etag = '"variant-b"';
  assert.equal((await transport.respond(request())).status, 502);
  transport.release(1, url);
  assert.equal((await transport.respond(request())).status, 404);
  const pendingUrl = transport.create(
    1,
    "https://publisher.example.test/second.mp3",
  );
  etag = '"variant-a"';
  const stream = await transport.respond(new Request(pendingUrl));
  const signal = calls.at(-1).signal;
  transport.release(1);
  assert.equal(signal.aborted, true);
  await stream.body.cancel();
  assert.equal((await transport.respond(new Request(pendingUrl))).status, 404);
  const progressive = new PodcastMediaTransport(
    () => undefined,
    async (url) => ({
      resolvedUrl: url,
      response: new Response(new Uint8Array([7, 8]), {
        headers: { "Content-Type": "audio/mpeg" },
      }),
    }),
  );
  const progressiveUrl = progressive.create(
    1,
    "https://cdn.example.test/chunked.mp3",
  );
  const chunked = await progressive.respond(new Request(progressiveUrl));
  assert.equal(chunked.status, 200);
  assert.deepEqual(
    new Uint8Array(await chunked.arrayBuffer()),
    new Uint8Array([7, 8]),
  );
  progressive.release(1);
  let policyFailures = 0;
  const blocked = new PodcastMediaTransport(
    () => undefined,
    async () => {
      throw new AudiobookPublisherError("insecure_audio_source");
    },
  );
  const blockedUrl = blocked.create(
    1,
    "https://publisher.example.test/downgrade",
    () => {
      policyFailures++;
    },
  );
  assert.equal((await blocked.respond(new Request(blockedUrl))).status, 502);
  assert.equal((await blocked.respond(new Request(blockedUrl))).status, 502);
  assert.equal(policyFailures, 1);
  blocked.release(1);
  assert.equal((await blocked.respond(new Request(blockedUrl))).status, 404);
  assert.equal(policyFailures, 1);
  console.log(
    "Podcast media capability contracts passed: ownership, Range, pinning, sanitized headers, retirement.",
  );
} finally {
  await rm(root, { recursive: true, force: true });
}
