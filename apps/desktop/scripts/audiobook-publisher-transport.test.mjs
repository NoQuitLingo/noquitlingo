import assert from "node:assert/strict";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = await mkdtemp(join(tmpdir(), "audiobook-publisher-contract-"));
const requests = [];
let streamClosed;
const server = createServer((request, response) => {
  requests.push({ path: request.url, headers: request.headers });
  if (request.url === "/redirect") {
    response.writeHead(302, { Location: "http://cdn.example.test/audio" });
    response.end();
    return;
  }
  if (request.url === "/private") {
    response.writeHead(302, { Location: "http://127.0.0.1/private" });
    response.end();
    return;
  }
  if (request.url === "/downgrade") {
    response.writeHead(302, {
      Location: "http://publisher.example.test/audio",
    });
    response.end();
    return;
  }
  if (request.url === "/missing") {
    response.writeHead(404);
    response.end("publisher secret error");
    return;
  }
  response.writeHead(200, { "Content-Type": "audio/mpeg" });
  response.write("audio-");
  if (request.url === "/slow") {
    response.once("close", () => streamClosed?.resolve());
    return;
  }
  response.end("bytes");
});
await new Promise((resolvePromise) =>
  server.listen(0, "127.0.0.1", resolvePromise),
);
const port = server.address().port;
const harness = (globalThis.__audiobookPublisherTransportTest = {
  port,
  answers: [{ address: "93.184.216.34", family: 4 }],
  lookups: [],
  pins: [],
});
try {
  const output = join(root, "publisher.mjs");
  await build({
    entryPoints: [resolve(here, "../src/main/audiobookPublisherTransport.ts")],
    bundle: true,
    format: "esm",
    platform: "node",
    outfile: output,
    logLevel: "silent",
    plugins: [
      {
        name: "fixture-network-routing",
        setup(context) {
          context.onResolve({ filter: /^node:dns\/promises$/ }, () => ({
            path: "dns",
            namespace: "fixture-dns",
          }));
          context.onLoad({ filter: /.*/, namespace: "fixture-dns" }, () => ({
            loader: "js",
            contents: `
        export async function lookup(hostname) {
          const h = globalThis.__audiobookPublisherTransportTest;
          h.lookups.push(hostname);
          if (hostname === "127.0.0.1") return [{ address: "127.0.0.1", family: 4 }];
          return h.answers;
        }
      `,
          }));
          context.onResolve({ filter: /^node:https?$/ }, (args) =>
            args.namespace === "file"
              ? { path: "http", namespace: "fixture-http" }
              : undefined,
          );
          context.onLoad({ filter: /.*/, namespace: "fixture-http" }, () => ({
            loader: "js",
            contents: `
        import { request as actualRequest } from "node:http";
        export function request(url, options, callback) {
          const h = globalThis.__audiobookPublisherTransportTest;
          const target = new URL(url);
          target.protocol = "http:";
          target.port = String(h.port);
          // Only the socket-routing seam is redirected to this owned fixture.
          // The production lookup callback must supply the validated pinned IP.
          return actualRequest(target, { ...options, lookup(host, flags, done) {
            options.lookup(host, flags, (error, address, family) => {
              h.pins.push({ host, address, family });
              done(error, "127.0.0.1", 4);
            });
          } }, callback);
        }
      `,
          }));
        },
      },
    ],
  });
  const {
    fetchAudiobookPublisher: fetchPublisher,
    isPublicAudiobookAddress: isPublic,
    canRelayAudiobookPublisherError: canRelay,
    AudiobookPublisherError,
  } = await import(pathToFileURL(output).href);
  for (const address of [
    "127.0.0.1",
    "10.0.0.1",
    "172.16.0.1",
    "192.168.1.1",
    "100.64.0.1",
    "169.254.169.254",
    "192.0.2.1",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "::1",
    "fc00::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "2002:7f00:1::1",
    "2001:db8::1",
    "3fff::1",
  ])
    assert.equal(isPublic(address), false, address);
  for (const address of ["93.184.216.34", "8.8.8.8", "2606:4700:4700::1111"])
    assert.equal(isPublic(address), true, address);
  const signal = new AbortController().signal;
  for (const value of [
    "file:///etc/passwd",
    "https://user:secret@publisher.example.test/audio",
    "http://127.0.0.1/private",
    "not-a-url",
  ]) {
    await assert.rejects(
      fetchPublisher(value, signal),
      (error) => error.kind === "unsafe_url" && !canRelay(error),
    );
  }
  assert.equal(requests.length, 0);
  harness.answers = [
    { address: "93.184.216.34", family: 4 },
    { address: "10.0.0.1", family: 4 },
  ];
  await assert.rejects(
    fetchPublisher("http://publisher.example.test/audio", signal),
    (error) => error.kind === "unsafe_url",
  );
  assert.equal(
    requests.length,
    0,
    "a mixed private/public DNS answer must not dial",
  );
  harness.answers = [{ address: "93.184.216.34", family: 4 }];
  const response = await fetchPublisher(
    "http://publisher.example.test/redirect",
    signal,
  );
  assert.equal(await response.text(), "audio-bytes");
  assert.deepEqual(
    harness.pins.map((pin) => pin.address),
    ["93.184.216.34", "93.184.216.34"],
  );
  assert.deepEqual(
    harness.pins.map((pin) => pin.host),
    ["publisher.example.test", "cdn.example.test"],
  );
  for (const request of requests) {
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.headers.cookie, undefined);
    assert.equal(request.headers["accept-encoding"], "identity");
  }
  const before = requests.length;
  await assert.rejects(
    fetchPublisher("http://publisher.example.test/private", signal),
    (error) => error.kind === "unsafe_url",
  );
  assert.equal(
    requests.length,
    before + 1,
    "private redirect must not be requested",
  );
  await assert.rejects(
    fetchPublisher("https://publisher.example.test/downgrade", signal),
    (error) => error.kind === "unsafe_url",
  );
  await assert.rejects(
    fetchPublisher("http://publisher.example.test/missing", signal),
    (error) =>
      error.status === 404 &&
      !canRelay(error) &&
      !error.message.includes("publisher secret"),
  );
  for (const status of [401, 403, 408, 429, 500, 503])
    assert.equal(
      canRelay(new AudiobookPublisherError("network", status)),
      true,
    );
  for (const status of [206, 400, 404, 410, 416])
    assert.equal(
      canRelay(new AudiobookPublisherError("network", status)),
      false,
    );
  assert.equal(canRelay(new Error("ENOSPC")), false);
  const controller = new AbortController();
  streamClosed = Promise.withResolvers();
  const slow = await fetchPublisher(
    "http://publisher.example.test/slow",
    controller.signal,
  );
  const reading = slow.text();
  const rejected = assert.rejects(reading);
  controller.abort();
  await rejected;
  await Promise.race([
    streamClosed.promise,
    new Promise((_, reject) => {
      const timer = setTimeout(
        () => reject(new Error("upstream was not closed")),
        2000,
      );
      timer.unref();
    }),
  ]);
} finally {
  server.closeAllConnections();
  await new Promise((resolvePromise) => server.close(resolvePromise));
  delete globalThis.__audiobookPublisherTransportTest;
  await rm(root, { recursive: true, force: true });
}
