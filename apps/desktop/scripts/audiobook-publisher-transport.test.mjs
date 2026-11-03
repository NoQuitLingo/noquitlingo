import assert from "node:assert/strict";
import { EventEmitter, getEventListeners } from "node:events";
import { createServer, request as httpRequest } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { Readable } from "node:stream";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const root = await mkdtemp(join(tmpdir(), "audiobook-publisher-contract-"));
const requests = [];
const server = createServer((request, response) => {
  requests.push({ path: request.url, headers: request.headers });
  const redirect = {
    "/redirect": "http://cdn.example.test/audio#ignored",
    "/secure-redirect": "https://cdn.example.test/audio#ignored",
    "/private": "http://127.0.0.1/private",
    "/unsafe-dns": "http://private.example.test/audio",
    "/downgrade": "http://publisher.example.test/audio",
    "/loop": "/loop",
  }[request.url];
  if (redirect) {
    response.writeHead(302, { Location: redirect });
    response.end();
    return;
  }
  if (request.url === "/range") {
    response.writeHead(206, {
      "Content-Type": "audio/mpeg",
      "Content-Range": "bytes 2-5/10",
      "Content-Length": "4",
    });
    response.end("2345");
    return;
  }
  if (request.url === "/unsatisfiable") {
    response.writeHead(416, { "Content-Range": "bytes */10" });
    response.end();
    return;
  }
  if (request.url === "/redirect-missing") {
    response.writeHead(302);
    response.end();
    return;
  }
  if (request.url === "/missing") {
    response.writeHead(404);
    response.end("publisher secret error");
    return;
  }
  if (request.url === "/encoded") {
    response.writeHead(200, { "Content-Encoding": "gzip" });
    response.end("not identity bytes");
    return;
  }
  if (request.url === "/headers-pending") return;
  response.writeHead(200, {
    "Content-Type": "audio/mpeg",
    ...(request.url === "/truncated" ? { "Content-Length": "100" } : {}),
  });
  response.write("audio-");
  if (request.url === "/slow") return;
  if (request.url === "/truncated") {
    response.flushHeaders();
    setImmediate(() => response.destroy());
    return;
  }
  response.end("bytes");
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const port = server.address().port;
const harness = (globalThis.__audiobookPublisherTransportTest = {
  answers: [{ address: "93.184.216.34", family: "ipv4" }],
  lookups: [],
  routes: [],
  clients: [],
  partitions: [],
  route: "DIRECT",
  produced: 0,
});

// Only the Electron boundary is replaced. The public transport owns URL policy,
// per-hop screening, cancellation and the bounded Web stream in these tests.
class FixtureRequest extends EventEmitter {
  constructor(options) {
    super();
    this.options = options;
    this.aborted = false;
    this.closed = Promise.withResolvers();
    this.sent = Promise.withResolvers();
    harness.clients.push(this);
  }
  abort() {
    if (this.aborted) return;
    this.aborted = true;
    this.source?.destroy();
    this.actual?.destroy();
    queueMicrotask(() => this.finish());
  }
  finish() {
    if (this.didClose) return;
    this.didClose = true;
    this.emit("close");
    this.closed.resolve();
  }
  followRedirect() {
    assert.fail(
      "redirects must abort synchronously and use a screened new GET",
    );
  }
  end() {
    // Electron's bodyless Writable finishes and closes before URLLoader headers.
    queueMicrotask(() => this.emit("close"));
    const target = new URL(this.options.url);
    if (target.pathname === "/bounded") {
      const owner = this;
      let remaining = 32 * 1024 * 1024;
      this.source = new Readable({
        highWaterMark: 64 * 1024,
        read() {
          const size = Math.min(remaining, 16 * 1024);
          if (!size) return this.push(null);
          remaining -= size;
          harness.produced += size;
          this.push(Buffer.alloc(size, 7));
        },
      });
      this.source.statusCode = 200;
      this.source.headers = { "content-type": "audio/mpeg" };
      this.source.once("close", () => owner.finish());
      this.source.once("end", () => owner.finish());
      queueMicrotask(() => {
        this.sent.resolve();
        if (!this.aborted) this.emit("response", this.source);
      });
      return;
    }
    this.actual = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path: target.pathname + target.search,
        headers: this.options.headers,
      },
      (response) => {
        this.source = response;
        if (
          [301, 302, 303, 307, 308].includes(response.statusCode) &&
          response.headers.location
        ) {
          this.emit(
            "redirect",
            response.statusCode,
            "GET",
            new URL(response.headers.location, target).href,
            response.headers,
          );
          assert.equal(
            this.aborted,
            true,
            "abort must happen inside redirect event",
          );
          return;
        }
        response.once("end", () => this.finish());
        response.once("close", () => this.finish());
        this.emit("response", response);
      },
    );
    this.actual.on("error", (error) => {
      if (!this.aborted) this.emit("error", error);
      this.finish();
    });
    this.actual.once("finish", () => this.sent.resolve());
    this.actual.end();
  }
}
const fixtureSession = {
  resolveProxy(url) {
    harness.routes.push(url);
    return harness.routeWork?.() ?? Promise.resolve(harness.route);
  },
  resolveHost(hostname) {
    harness.lookups.push(hostname);
    return (
      harness.dnsWork?.() ??
      Promise.resolve({
        endpoints: harness.answersByHost?.[hostname] ?? harness.answers,
      })
    );
  },
};
harness.net = { request: (options) => new FixtureRequest(options) };
harness.session = {
  fromPartition(name, options) {
    harness.partitions.push({ name, options });
    return fixtureSession;
  },
};
const signal = new AbortController().signal;
const networkFailure = (error) =>
  error.kind === "network" && !error.message.includes("example.test");
const unsafe = (error) => error.kind === "unsafe_url";
const tick = () => new Promise((done) => setImmediate(done));
try {
  const output = join(root, "publisher.mjs");
  await build({
    entryPoints: {
      publisher: resolve(here, "../src/main/audiobookPublisherTransport.ts"),
      network: resolve(here, "../src/main/outboundNetworkPolicy.ts"),
    },
    bundle: true,
    format: "esm",
    platform: "node",
    outdir: root,
    outExtension: { ".js": ".mjs" },
    logLevel: "silent",
    plugins: [
      {
        name: "fixture-electron",
        setup(context) {
          context.onResolve({ filter: /^electron$/ }, () => ({
            path: "electron",
            namespace: "fixture",
          }));
          context.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({
            loader: "js",
            contents: `const h = globalThis.__audiobookPublisherTransportTest;
            export const net = h.net; export const session = h.session;`,
          }));
        },
      },
    ],
  });
  const {
    fetchAudiobookPublisher: fetchPublisher,
    fetchPodcastPublisher,
    canRelayAudiobookPublisherError: canRelay,
    AudiobookPublisherError,
    PUBLIC_AUDIO_SESSION_PARTITION,
  } = await import(pathToFileURL(output).href);
  assert.equal(PUBLIC_AUDIO_SESSION_PARTITION, "lumoralingo-public-audio");
  assert.deepEqual(harness.partitions, [], "session creation must be lazy");
  const {
    isPublicOutboundAddress: isPublic,
    normalizeDesktopNetworkSettings: normalizeNetwork,
  } = await import(pathToFileURL(join(root, "network.mjs")).href);
  assert.deepEqual(
    normalizeNetwork({ trustedDnsCidrs: [" 198.18.0.0/16 ", "198.18.0.0/16"] }),
    { trustedDnsCidrs: ["198.18.0.0/16"] },
  );
  assert.deepEqual(
    normalizeNetwork({ trustedDnsCidrs: ["198.18.0.0/15", "198.19.1.7/32"] }),
    { trustedDnsCidrs: ["198.18.0.0/15", "198.19.1.7/32"] },
  );
  for (const ranges of [
    null,
    "198.18.0.0/16",
    [null],
    [1],
    new Array(1),
    ["0.0.0.0/0"],
    ["10.0.0.0/8"],
    ["127.0.0.0/8"],
    ["169.254.0.0/16"],
    ["::/0"],
    ["198.18.0.1/16"],
    ["198.19.0.0/15"],
    ["198.18.0.0/14"],
    ["198.18.0.0/33"],
    ["198.18.0.0/016"],
    ["198.18.256.0/24"],
    ["198.18.0.0/16", "invalid"],
  ])
    assert.throws(
      () => normalizeNetwork({ trustedDnsCidrs: ranges }),
      TypeError,
    );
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
    "198.18.1.124",
    "198.19.0.1",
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

  for (const value of [
    "file:///etc/passwd",
    "https://user:secret@publisher.example.test/audio",
    "not-a-url",
    "http://198.18.1.124/audio",
    "http://3323068796/audio",
    "http://127.0.0.1/audio",
    "http://localhost/audio",
    "http://host.internal/audio",
    "http://host.local./audio",
    "http://host.lan/audio",
    "http://singlelabel/audio",
    "http://[::ffff:198.18.1.124]/audio",
    "http://[2002:7f00:1::1]/audio",
  ])
    await assert.rejects(
      fetchPublisher(value, signal),
      (error) => unsafe(error) && !canRelay(error),
    );
  assert.equal(harness.clients.length, 0);
  for (const range of [
    "bytes=-",
    "bytes=0-2,4-6",
    "items=0-1",
    "bytes=1-2\r\nX: y",
  ])
    await assert.rejects(
      fetchPodcastPublisher(
        "https://publisher.example.test/audio",
        signal,
        undefined,
        range,
      ),
      unsafe,
    );

  const ranged = await fetchPodcastPublisher(
    "https://publisher.example.test/range",
    signal,
    undefined,
    "bytes=2-5",
  );
  assert.equal(ranged.resolvedUrl, "https://publisher.example.test/range");
  assert.equal(ranged.response.status, 206);
  assert.equal(ranged.response.headers.get("content-range"), "bytes 2-5/10");
  assert.equal(await ranged.response.text(), "2345");
  assert.equal(requests.at(-1).headers.range, "bytes=2-5");
  const unsatisfiable = await fetchPodcastPublisher(
    "https://publisher.example.test/unsatisfiable",
    signal,
    undefined,
    "bytes=20-",
  );
  assert.equal(unsatisfiable.response.status, 416);
  assert.equal(
    unsatisfiable.response.headers.get("content-range"),
    "bytes */10",
  );
  await unsatisfiable.response.text();
  await assert.rejects(
    fetchPublisher("https://publisher.example.test/range", signal),
    (error) => error.status === 206,
  );
  assert.deepEqual(harness.partitions, [
    { name: PUBLIC_AUDIO_SESSION_PARTITION, options: { cache: false } },
  ]);

  harness.answers = [{ address: "93.184.216.34" }, { address: "10.0.0.1" }];
  const beforeMixed = harness.clients.length;
  await assert.rejects(
    fetchPublisher("http://publisher.example.test/audio", signal),
    unsafe,
  );
  assert.equal(
    harness.clients.length,
    beforeMixed,
    "mixed unsafe DNS cannot request",
  );
  harness.answers = [];
  await assert.rejects(
    fetchPublisher("http://publisher.example.test/audio", signal),
    unsafe,
  );
  harness.answers = [{ address: "93.184.216.34" }];
  harness.lookups.length = 0;
  const redirected = await fetchPodcastPublisher(
    "https://publisher.example.test/secure-redirect",
    signal,
    undefined,
    null,
  );
  assert.equal(redirected.resolvedUrl, "https://cdn.example.test/audio");
  assert.equal(await redirected.response.text(), "audio-bytes");
  assert.deepEqual(harness.lookups, [
    "publisher.example.test",
    "cdn.example.test",
  ]);
  const beforeInsecure = harness.clients.length;
  const insecure = (error) =>
    error instanceof AudiobookPublisherError &&
    error.kind === "insecure_audio_source" &&
    !canRelay(error);
  await assert.rejects(
    fetchPodcastPublisher(
      "http://publisher.example.test/audio",
      signal,
      undefined,
      null,
    ),
    insecure,
  );
  assert.equal(harness.clients.length, beforeInsecure);
  await assert.rejects(
    fetchPodcastPublisher(
      "https://publisher.example.test/downgrade",
      signal,
      undefined,
      null,
    ),
    insecure,
  );
  assert.equal(harness.clients.length, beforeInsecure + 1);
  const beforePrivate = harness.clients.length;
  await assert.rejects(
    fetchPublisher("http://publisher.example.test/private", signal),
    unsafe,
  );
  assert.equal(harness.clients.length, beforePrivate + 1);
  harness.answersByHost = {
    "private.example.test": [{ address: "169.254.169.254" }],
  };
  const beforeDnsRedirect = harness.clients.length;
  await assert.rejects(
    fetchPublisher("http://publisher.example.test/unsafe-dns", signal),
    unsafe,
  );
  assert.equal(harness.clients.length, beforeDnsRedirect + 1);
  delete harness.answersByHost;
  await assert.rejects(
    fetchPublisher("https://publisher.example.test/downgrade", signal),
    unsafe,
  );
  await assert.rejects(
    fetchPublisher("https://publisher.example.test/redirect-missing", signal),
    unsafe,
  );
  const beforeLoop = harness.clients.length;
  await assert.rejects(
    fetchPublisher("https://publisher.example.test/loop", signal),
    unsafe,
  );
  assert.equal(
    harness.clients.length,
    beforeLoop + 6,
    "at most five redirects are followed",
  );
  await assert.rejects(
    fetchPublisher("https://publisher.example.test/encoded", signal),
    networkFailure,
  );
  await assert.rejects(
    fetchPublisher("https://publisher.example.test/missing", signal),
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

  // Fake IPs are automatic, independent of absent/empty/narrow legacy Python trust.
  for (const network of [
    undefined,
    { trustedDnsCidrs: [] },
    { trustedDnsCidrs: ["198.18.0.0/16"] },
  ]) {
    harness.answers = [{ address: "198.19.1.124" }];
    assert.equal(
      await (
        await fetchPublisher(
          "https://publisher.example.test/audio",
          signal,
          network,
        )
      ).text(),
      "audio-bytes",
    );
  }
  harness.answers = [
    { address: "198.18.1.124" },
    { address: "169.254.169.254" },
  ];
  await assert.rejects(
    fetchPublisher("https://publisher.example.test/audio", signal),
    unsafe,
  );
  await assert.rejects(
    fetchPublisher("https://publisher.example.test/audio", signal, {
      trustedDnsCidrs: ["0.0.0.0/0"],
    }),
    unsafe,
  );

  harness.route = "PROXY system-proxy.example:8080";
  harness.dnsWork = () =>
    Promise.reject(new Error("proxy-only hostname has no local DNS"));
  harness.lookups.length = 0;
  const proxied = await fetchPodcastPublisher(
    "https://proxy-only.example.test/secure-redirect",
    signal,
    undefined,
    null,
  );
  assert.equal(proxied.resolvedUrl, "https://cdn.example.test/audio");
  assert.equal(await proxied.response.text(), "audio-bytes");
  assert.deepEqual(
    harness.lookups,
    [],
    "explicit proxies own hostname resolution",
  );
  const beforeUnsafeProxy = harness.clients.length;
  await assert.rejects(
    fetchPublisher("http://127.0.0.1/audio", signal),
    unsafe,
  );
  assert.equal(harness.clients.length, beforeUnsafeProxy);
  harness.route = "PROXY system-proxy.example:8080; DIRECT";
  assert.equal(
    await (
      await fetchPublisher("http://proxy-only.example.test/audio", signal)
    ).text(),
    "audio-bytes",
  );
  assert.deepEqual(
    harness.lookups,
    [],
    "a proxy preference with DIRECT fallback still delegates DNS",
  );
  harness.route = "DIRECT; PROXY system-proxy.example:8080";
  await assert.rejects(
    fetchPublisher("http://publisher.example.test/audio", signal),
    networkFailure,
  );
  delete harness.dnsWork;
  harness.route = "DIRECT";
  harness.answers = [{ address: "93.184.216.34" }];

  const preAborted = new AbortController();
  preAborted.abort();
  const beforeAbort = harness.clients.length;
  await assert.rejects(
    fetchPublisher("http://publisher.example.test/audio", preAborted.signal),
    { name: "AbortError" },
  );
  assert.equal(harness.clients.length, beforeAbort);
  for (const phase of ["routeWork", "dnsWork"]) {
    const pending = Promise.withResolvers();
    harness[phase] = () => pending.promise;
    const abort = new AbortController();
    const waiting = fetchPublisher(
      "http://publisher.example.test/audio",
      abort.signal,
    );
    await tick();
    abort.abort();
    await assert.rejects(waiting, { name: "AbortError" });
    pending.resolve(
      phase === "routeWork" ? "DIRECT" : { endpoints: harness.answers },
    );
    delete harness[phase];
    await tick();
    assert.equal(
      harness.clients.length,
      beforeAbort,
      "late resolver completion cannot request",
    );
  }
  for (const phase of ["routeWork", "dnsWork"]) {
    harness[phase] = () => new Promise(() => {});
    mock.timers.enable({ apis: ["setTimeout"] });
    try {
      const waiting = fetchPublisher(
        "http://publisher.example.test/audio",
        signal,
      );
      const rejection = assert.rejects(waiting, networkFailure);
      await tick();
      mock.timers.tick(30_001);
      await rejection;
    } finally {
      mock.timers.reset();
      delete harness[phase];
    }
  }
  const headerAbort = new AbortController();
  const waitingHeaders = fetchPublisher(
    "http://publisher.example.test/headers-pending",
    headerAbort.signal,
  );
  const headerRejection = assert.rejects(waitingHeaders, {
    name: "AbortError",
  });
  await tick();
  const pendingClient = harness.clients.at(-1);
  await pendingClient.sent.promise;
  headerAbort.abort();
  await headerRejection;
  await pendingClient.closed.promise;
  assert.equal(pendingClient.aborted, true);
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const waiting = fetchPublisher(
      "http://publisher.example.test/headers-pending",
      signal,
    );
    const rejection = assert.rejects(waiting, networkFailure);
    await tick();
    const client = harness.clients.at(-1);
    await client.sent.promise;
    mock.timers.tick(30_001);
    await rejection;
    assert.equal(client.aborted, true);
  } finally {
    mock.timers.reset();
  }

  for (const consume of [false, true]) {
    const abort = new AbortController();
    const response = await fetchPublisher(
      "http://publisher.example.test/slow",
      abort.signal,
    );
    const client = harness.clients.at(-1);
    const reading = consume ? response.text() : undefined;
    const rejection = reading
      ? assert.rejects(reading, { name: "AbortError" })
      : undefined;
    abort.abort();
    if (rejection) await rejection;
    else await assert.rejects(response.text(), { name: "AbortError" });
    await client.closed.promise;
    assert.equal(client.aborted, true);
  }
  const cancelled = await fetchPublisher(
    "http://publisher.example.test/slow",
    signal,
  );
  const cancelledClient = harness.clients.at(-1);
  await cancelled.body.cancel();
  await cancelledClient.closed.promise;
  assert.equal(cancelledClient.aborted, true);
  const truncated = await fetchPublisher(
    "http://publisher.example.test/truncated",
    signal,
  );
  await assert.rejects(truncated.text(), networkFailure);
  const failed = await fetchPublisher(
    "http://publisher.example.test/slow",
    signal,
  );
  const failedClient = harness.clients.at(-1);
  // Electron destroys the Readable first, then emits the request error in the
  // same call stack, before the Readable's scheduled error and close events.
  failedClient.source.destroy(new Error("secret publisher URL"));
  failedClient.emit("error", new Error("secret publisher URL"));
  await assert.rejects(failed.text(), networkFailure);
  await failedClient.closed.promise;

  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const stalled = await fetchPublisher(
      "http://publisher.example.test/slow",
      signal,
    );
    const reading = stalled.text();
    const rejection = assert.rejects(reading, networkFailure);
    await tick();
    mock.timers.tick(30_001);
    await rejection;
    assert.equal(
      harness.clients.at(-1).aborted,
      true,
      "a demanded body read must be bounded",
    );
  } finally {
    mock.timers.reset();
  }
  const completedAbort = new AbortController();
  const completed = await fetchPublisher(
    "http://publisher.example.test/audio",
    completedAbort.signal,
  );
  assert.equal(await completed.text(), "audio-bytes");
  const completedClient = harness.clients.at(-1);
  completedAbort.abort();
  assert.equal(
    completedClient.aborted,
    false,
    "normal completion removes lifetime abort handling",
  );

  // A paused consumer cannot accumulate an episode or acquire a body deadline.
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const response = await fetchPublisher(
      "http://publisher.example.test/bounded",
      signal,
    );
    await tick();
    assert.ok(
      harness.produced <= 256 * 1024,
      `paused production: ${harness.produced}`,
    );
    const produced = harness.produced;
    mock.timers.tick(60_000);
    await tick();
    assert.equal(harness.produced, produced);
    assert.equal(harness.clients.at(-1).aborted, false);
    const reader = response.body.getReader();
    assert.ok((await reader.read()).value.byteLength > 0);
    await reader.cancel();
  } finally {
    mock.timers.reset();
  }

  for (const client of harness.clients) {
    const options = client.options;
    assert.equal(options.session, fixtureSession);
    assert.equal(options.credentials, "omit");
    assert.equal(options.useSessionCookies, false);
    assert.equal(options.cache, "no-store");
    assert.equal(options.referrerPolicy, "no-referrer");
    assert.equal(options.redirect, "manual");
    assert.equal(options.method, "GET");
    assert.deepEqual(
      Object.keys(options.headers).sort(),
      options.headers.Range
        ? ["Accept-Encoding", "Range", "User-Agent"]
        : ["Accept-Encoding", "User-Agent"],
    );
    await client.closed.promise;
    assert.equal(client.listenerCount("redirect"), 0);
    assert.equal(client.listenerCount("response"), 0);
  }
  assert.equal(getEventListeners(signal, "abort").length, 0);
  for (const request of requests) {
    assert.equal(request.headers.authorization, undefined);
    assert.equal(request.headers.cookie, undefined);
    assert.equal(request.headers.referer, undefined);
    assert.equal(request.headers["accept-encoding"], "identity");
  }
  console.log(
    "Publisher contracts passed: system routes, isolated credentials, per-hop screening, identity ranges, cancellation, bounded streaming.",
  );
} finally {
  mock.timers.reset();
  for (const client of harness.clients) client.abort();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  delete globalThis.__audiobookPublisherTransportTest;
  await rm(root, { recursive: true, force: true });
}
