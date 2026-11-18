import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  access,
  mkdir,
  mkdtemp,
  readFile,
  readdir,
  rm,
  writeFile,
} from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { build } from "esbuild";

const here = dirname(fileURLToPath(import.meta.url));
const sourcePath = resolve(here, "../src/main/audiobookDownloadIpc.ts");
const source = readFileSync(sourcePath, "utf8");
const preload = readFileSync(resolve(here, "../src/preload/index.ts"), "utf8");
const contract = readFileSync(resolve(here, "../src/shared/ipc.ts"), "utf8");

assert(
  source.includes(
    'AUDIOBOOK_DOWNLOAD_PROTOCOL_SCHEME = "lumoralingo-audiobook"',
  ),
  "retained audiobooks must use their dedicated local protocol",
);
assert(
  source.includes('createHash("sha256")') &&
    source.includes('sha256: digest.digest("hex")') &&
    source.includes("received !== length"),
  "main-process publication must hash local bytes and verify supplied response length",
);
assert(
  source.includes(".partial") &&
    source.includes("await rename(temporaryPath, finalPath)"),
  "download publication must stage and atomically rename",
);
assert(
  source.includes("Content-Range") && source.includes("status: 416"),
  "the retained-audio protocol must support ranges and unsatisfied ranges",
);
assert(
  source.includes("identity.ownerHash !== activeOwnerHash") &&
    source.includes("abortTransfersExcept"),
  "protocol reads and transfers must be fenced by the admitted owner",
);
assert(
  source.includes("indexMutation") && source.includes("persistIndex"),
  "the main-process retained index must serialize atomic mutations",
);
assert(
  source.includes("cleanupOrphanedFiles") && source.includes(".partial"),
  "startup index loading must remove interrupted and orphaned payloads",
);
assert(
  source.includes("isApprovedSourceUrl(new URL(request.sourceUrl))"),
  "main-process fetching must reject URLs outside the approved backend boundary",
);
assert(
  source.includes("transfer.controller.abort()") &&
    source.includes("await rm(temporaryPath, { force: true })"),
  "cancellation must abort the transfer and clean its staging payload",
);
assert(
  source.includes("await rm(finalPath, { force: true })") &&
    source.includes("current.entries[identityKey] = entry"),
  "failed manifest publication must remove the newly published payload",
);
assert(
  source.includes("await validEntryFile(root, entry)"),
  "removal must not follow a replaced owner directory outside the managed root",
);
assert(
  !source.includes("dataBase64"),
  "large audiobook audio must never cross IPC as base64",
);
assert(
  preload.includes("storeAudiobookDownload") &&
    contract.includes("StoreDesktopAudiobookDownloadRequest"),
  "the sandboxed preload must expose only the typed audiobook download contract",
);

const CHANNELS = {
  admit: "desktop:audiobook-download:admit-owner",
  cancel: "desktop:audiobook-download:cancel",
  exists: "desktop:audiobook-download:exists",
  progress: "desktop:audiobook-download:progress",
  remove: "desktop:audiobook-download:remove",
  revoke: "desktop:audiobook-download:revoke-owner",
  purge: "desktop:audiobook-download:purge-owner",
  store: "desktop:audiobook-download:store",
};
const OWNER_SCOPE = '["https://backend.test","account-a"]';
const encoder = new TextEncoder();
const hash = (value) => createHash("sha256").update(value).digest("hex");
const hash48 = (value) => hash(value).slice(0, 48);
const exists = (path) =>
  access(path).then(
    () => true,
    () => false,
  );
async function waitUntil(predicate, label) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolvePromise) => setTimeout(resolvePromise, 5));
  }
  throw new Error(`Timed out waiting for ${label}`);
}

const buildDirectory = await mkdtemp(join(tmpdir(), "lumora-audiobook-build-"));
const bundledModulePath = join(
  buildDirectory,
  "audiobook-download-runtime.mjs",
);
globalThis.__lumoraAudiobookElectronHarness = {
  fetch: () => {
    throw new Error("unexpected_fetch");
  },
  protocolHandler: null,
};
await build({
  bundle: true,
  entryPoints: [sourcePath],
  format: "esm",
  logLevel: "silent",
  outfile: bundledModulePath,
  platform: "node",
  plugins: [
    {
      name: "electron-runtime-harness",
      setup(context) {
        context.onResolve({ filter: /audiobookPublisherTransport$/ }, () => ({
          namespace: "audiobook-publisher",
          path: "publisher",
        }));
        context.onLoad(
          { filter: /.*/, namespace: "audiobook-publisher" },
          () => ({
            contents: `
            import { AudiobookPublisherError, canRelayAudiobookPublisherError } from ${JSON.stringify(resolve(here, "../src/main/audiobookPublisherTransport.ts").replace(/\\/g, "/"))};
            export { AudiobookPublisherError, canRelayAudiobookPublisherError };
            globalThis.__lumoraAudiobookElectronHarness.PublisherError = AudiobookPublisherError;
            export const fetchAudiobookPublisher = (url, signal, network) => globalThis.__lumoraAudiobookElectronHarness.publisherFetch(url, { signal, network });
          `,
            loader: "js",
            resolveDir: here,
          }),
        );
        context.onResolve({ filter: /^node:fs\/promises$/ }, (args) =>
          args.namespace === "file"
            ? { namespace: "audiobook-fs", path: args.path }
            : undefined,
        );
        context.onLoad({ filter: /.*/, namespace: "audiobook-fs" }, () => ({
          contents: `
            export * from "node:fs/promises";
            import { rename as actualRename } from "node:fs/promises";
            export async function rename(from, to) {
              await actualRename(from, to);
              await globalThis.__lumoraAudiobookElectronHarness.afterRename?.(from, to);
            }
          `,
          loader: "js",
        }));
        context.onResolve({ filter: /^electron$/ }, () => ({
          namespace: "electron-runtime-harness",
          path: "electron",
        }));
        context.onLoad(
          { filter: /.*/, namespace: "electron-runtime-harness" },
          () => ({
            contents: `
              const harness = globalThis.__lumoraAudiobookElectronHarness;
              export const net = { fetch: (...args) => harness.fetch(...args) };
              export const session = { fromPartition() {
                throw new Error("Unexpected live publisher session in retained-download fixture");
              } };
              export const protocol = {
                handle: (_scheme, handler) => { harness.protocolHandler = handler; },
              };
            `,
            loader: "js",
          }),
        );
      },
    },
  ],
});
const runtime = await import(pathToFileURL(bundledModulePath).href);

function requestFor({
  bookId = "book-a",
  bytes,
  ownerScope = OWNER_SCOPE,
  trackId = "track-a",
  transferId = `transfer-${trackId}`,
  sourceUrl = `https://backend.test/api/content/audiobook/books/${bookId}/chapters/${trackId}/download-source?media_token=approved`,
}) {
  return {
    bookId,
    sourceRevision: hash(`source:${bookId}:${trackId}`),
    ownerScope,
    trackId,
    transferId,
    sourceUrl,
  };
}

function responseFor(bytes, { includeLength = true } = {}) {
  const headers = { "content-type": "audio/mpeg" };
  if (includeLength) headers["content-length"] = String(bytes.byteLength);
  return new Response(bytes, { headers });
}

function controlledResponse(bytes) {
  let controller;
  let sent = false;
  const ready = Promise.withResolvers();
  const stream = new ReadableStream({
    start(value) {
      controller = value;
    },
    pull(value) {
      if (sent) return;
      sent = true;
      value.enqueue(bytes.slice(0, Math.max(1, Math.floor(bytes.length / 2))));
      ready.resolve();
    },
  });
  return {
    ready: ready.promise,
    response(signal) {
      signal?.addEventListener(
        "abort",
        () => controller.error(new DOMException("Aborted", "AbortError")),
        { once: true },
      );
      return new Response(stream, {
        headers: {
          "content-length": String(bytes.byteLength),
          "content-type": "audio/mpeg",
        },
      });
    },
    finish() {
      controller.enqueue(
        bytes.slice(Math.max(1, Math.floor(bytes.length / 2))),
      );
      controller.close();
    },
  };
}

function createHarness(
  root,
  fetchImplementation,
  {
    sourceOverride = {},
    relayEnabled = false,
    relayFetch = fetchImplementation,
    network,
  } = {},
) {
  runtime.resetAudiobookDownloadRuntimeForTests();
  const handlers = new Map();
  const progress = [];
  const calls = [];
  globalThis.__lumoraAudiobookElectronHarness.publisherFetch = (url, init) => {
    calls.push({ kind: "publisher", url, init });
    return fetchImplementation(url, init);
  };
  globalThis.__lumoraAudiobookElectronHarness.fetch = async (value, init) => {
    const url = new URL(value);
    calls.push({ kind: "backend", url: value, init });
    if (url.pathname.endsWith("/audio")) return relayFetch(value, init);
    const match = url.pathname.match(
      /\/books\/([^/]+)\/chapters\/([^/]+)\/download-source$/,
    );
    assert(match, "only chapter capabilities can resolve publisher sources");
    const [, bookId, trackId] = match;
    return Response.json({
      book_id: bookId,
      track_id: trackId,
      source_revision: hash(`source:${bookId}:${trackId}`),
      audio_url: `https://publisher.test/${trackId}.mp3`,
      relay_url: relayEnabled
        ? `${url.origin}${url.pathname.replace(/\/download-source$/, "/audio")}${url.search}`
        : null,
      ...sourceOverride,
    });
  };
  globalThis.__lumoraAudiobookElectronHarness.protocolHandler = null;
  globalThis.__lumoraAudiobookElectronHarness.afterRename = null;
  const ipcMain = {
    handle(channel, handler) {
      handlers.set(channel, handler);
    },
  };
  runtime.registerAudiobookDownloadProtocolHandler({
    getRootPath: () => root,
    logDesktop: () => undefined,
  });
  runtime.registerAudiobookDownloadIpcHandlers({
    getNetworkSettings: () => network,
    assertTrustedIpcSender: () => undefined,
    getRootPath: () => root,
    ipcMain,
    isApprovedSourceUrl: (url) =>
      url.origin === "https://backend.test" &&
      url.pathname.startsWith("/api/content/audiobook/"),
    logDesktop: () => undefined,
  });
  const event = {
    sender: {
      isDestroyed: () => false,
      send: (channel, payload) => {
        if (channel === CHANNELS.progress) progress.push(payload);
      },
    },
  };
  return {
    progress,
    calls,
    protocol: () => globalThis.__lumoraAudiobookElectronHarness.protocolHandler,
    invoke(channel, value) {
      const handler = handlers.get(channel);
      assert(handler, `missing IPC handler ${channel}`);
      return handler(event, value);
    },
  };
}

async function ownerFiles(root) {
  const ownerDirectory = join(root, hash48(OWNER_SCOPE));
  return readdir(ownerDirectory).catch(() => []);
}

const roots = [];
try {
  {
    const root = await mkdtemp(join(tmpdir(), "lumora-audiobook-success-"));
    roots.push(root);
    const bytes = encoder.encode("verified retained audiobook bytes");
    const request = {
      ...requestFor({ bytes }),
      url: "https://evil.example/arbitrary",
      headers: { Authorization: "must-not-leak" },
      expectedLength: 1,
      mediaRevision: "0".repeat(64),
      network: { trustedDnsCidrs: ["0.0.0.0/0"] },
    };
    const network = { trustedDnsCidrs: ["198.18.0.0/16"] };
    const harness = createHarness(root, async () => responseFor(bytes), {
      network,
      sourceOverride: { network: { trustedDnsCidrs: ["0.0.0.0/0"] } },
    });
    assert.equal(
      await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE }),
      true,
    );

    const result = await harness.invoke(CHANNELS.store, request);
    assert.equal(result.ok, true);
    assert.equal(result.byteSize, bytes.byteLength);
    assert.equal(result.sha256, hash(bytes));
    assert.notEqual(result.sha256, request.sourceRevision);
    assert.equal(harness.calls[0].url, request.sourceUrl);
    assert.equal(harness.calls[0].init.credentials, "omit");
    assert.equal(harness.calls[0].init.redirect, "error");
    assert.equal(harness.calls[1].url, "https://publisher.test/track-a.mp3");
    assert.equal(harness.calls[1].init.headers, undefined);
    assert.deepEqual(
      harness.calls[1].init.network,
      network,
      "trust comes only from local main-process settings, never IPC or publisher data",
    );
    assert.equal(await harness.invoke(CHANNELS.exists, request), true);
    assert(
      harness.progress.length > 0,
      "runtime transfer must publish progress",
    );

    const index = JSON.parse(
      await readFile(join(root, "index-v1.json"), "utf8"),
    );
    const serializedIndex = JSON.stringify(index);
    assert(!serializedIndex.includes(OWNER_SCOPE));
    assert(!serializedIndex.includes(request.bookId));
    assert(!serializedIndex.includes(request.trackId));

    const protocolHandler = harness.protocol();
    assert(protocolHandler, "the audiobook protocol handler must register");
    const head = await protocolHandler(
      new Request(result.storageRef, { method: "HEAD" }),
    );
    assert.equal(head.status, 200);
    assert.equal(head.headers.get("content-length"), String(bytes.byteLength));

    const range = await protocolHandler(
      new Request(result.storageRef, { headers: { Range: "bytes=3-8" } }),
    );
    assert.equal(range.status, 206);
    assert.equal(
      range.headers.get("content-range"),
      `bytes 3-8/${bytes.byteLength}`,
    );
    assert.deepEqual(
      new Uint8Array(await range.arrayBuffer()),
      bytes.slice(3, 9),
    );

    const unsatisfied = await protocolHandler(
      new Request(result.storageRef, { headers: { Range: "bytes=999-" } }),
    );
    assert.equal(unsatisfied.status, 416);
    assert.equal(
      unsatisfied.headers.get("content-range"),
      `bytes */${bytes.byteLength}`,
    );

    // Retire while filesystem validation is awaiting. Re-admitting the same
    // account must not revive the older request generation.
    const pendingRead = protocolHandler(new Request(result.storageRef));
    assert.equal(
      await harness.invoke(CHANNELS.revoke, { ownerScope: OWNER_SCOPE }),
      true,
    );
    await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE });
    assert.equal((await pendingRead).status, 404);

    // A response already created but not consumed is also retired.
    const openRead = await protocolHandler(new Request(result.storageRef));
    assert.equal(openRead.status, 200);
    await harness.invoke(CHANNELS.revoke, { ownerScope: OWNER_SCOPE });
    await assert.rejects(openRead.arrayBuffer());
    assert.equal(
      (await protocolHandler(new Request(result.storageRef))).status,
      404,
    );
    assert.equal(await harness.invoke(CHANNELS.exists, request), false);

    await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE });
    assert.equal(await harness.invoke(CHANNELS.remove, request), true);
    assert.equal(await harness.invoke(CHANNELS.exists, request), false);
  }

  {
    const root = await mkdtemp(join(tmpdir(), "lumora-audiobook-erasure-"));
    roots.push(root);
    const bytes = encoder.encode(
      "shared public chapter, separate private downloads",
    );
    const harness = createHarness(root, async () => responseFor(bytes));
    const alice = requestFor({ bytes });
    const bobScope = '["https://backend.test","account-b"]';
    const bob = { ...requestFor({ bytes }), ownerScope: bobScope };
    await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE });
    assert.equal((await harness.invoke(CHANNELS.store, alice)).ok, true);
    await harness.invoke(CHANNELS.admit, { ownerScope: bobScope });
    assert.equal((await harness.invoke(CHANNELS.store, bob)).ok, true);
    assert.equal(
      await harness.invoke(CHANNELS.purge, { ownerScope: OWNER_SCOPE }),
      true,
    );
    assert.equal(await harness.invoke(CHANNELS.exists, bob), true);
    assert.deepEqual(await ownerFiles(root), []);
    assert.equal(
      await harness.invoke(CHANNELS.purge, { ownerScope: OWNER_SCOPE }),
      true,
    );
    const index = JSON.parse(
      await readFile(join(root, "index-v1.json"), "utf8"),
    );
    assert.equal(Object.values(index.entries).length, 1);
    assert.equal(Object.values(index.entries)[0].ownerHash, hash48(bobScope));
  }

  {
    const root = await mkdtemp(join(tmpdir(), "lumora-audiobook-admission-"));
    roots.push(root);
    const bytes = encoder.encode("bounded transfer admission");
    const harness = createHarness(root, async () => responseFor(bytes));
    await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE });
    const requests = [0, 1, 2].map((index) =>
      requestFor({ bytes, trackId: `track-${index}` }),
    );
    const first = harness.invoke(CHANNELS.store, requests[0]);
    const second = harness.invoke(CHANNELS.store, requests[1]);
    assert.deepEqual(await harness.invoke(CHANNELS.store, requests[2]), {
      ok: false,
      errorCode: "write_failed",
    });
    for (const request of requests.slice(0, 2))
      await harness.invoke(CHANNELS.cancel, { transferId: request.transferId });
    assert.equal((await first).ok, false);
    assert.equal((await second).ok, false);
    assert.deepEqual(await ownerFiles(root), []);
  }

  {
    const root = await mkdtemp(join(tmpdir(), "lumora-audiobook-cancel-"));
    roots.push(root);
    const bytes = encoder.encode("cancel this transfer after its first chunk");
    const controlled = controlledResponse(bytes);
    const request = requestFor({ bytes, transferId: "cancel-transfer" });
    const harness = createHarness(root, async (_url, init) =>
      controlled.response(init?.signal),
    );
    await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE });
    const storing = harness.invoke(CHANNELS.store, request);
    await waitUntil(() => harness.progress.length > 0, "download progress");
    assert.equal(
      await harness.invoke(CHANNELS.cancel, { transferId: request.transferId }),
      true,
    );
    assert.deepEqual(await storing, { ok: false, errorCode: "cancelled" });
    assert.deepEqual(await ownerFiles(root), []);
  }

  {
    const root = await mkdtemp(join(tmpdir(), "lumora-audiobook-revoke-"));
    roots.push(root);
    const bytes = encoder.encode("revoke this owner during transfer");
    const controlled = controlledResponse(bytes);
    const request = requestFor({ bytes, transferId: "revoke-transfer" });
    const harness = createHarness(root, async (_url, init) =>
      controlled.response(init?.signal),
    );
    await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE });
    const storing = harness.invoke(CHANNELS.store, request);
    await waitUntil(() => harness.progress.length > 0, "download progress");
    await harness.invoke(CHANNELS.revoke, { ownerScope: OWNER_SCOPE });
    assert.deepEqual(await storing, {
      ok: false,
      errorCode: "account_changed",
    });
    assert.deepEqual(await ownerFiles(root), []);
  }

  {
    const root = await mkdtemp(
      join(tmpdir(), "lumora-audiobook-late-publication-"),
    );
    roots.push(root);
    const bytes = encoder.encode("retire after the index rename started");
    const request = requestFor({ bytes });
    const harness = createHarness(root, async () => responseFor(bytes));
    await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE });
    const renamed = Promise.withResolvers();
    const finish = Promise.withResolvers();
    globalThis.__lumoraAudiobookElectronHarness.afterRename = async (
      _from,
      to,
    ) => {
      if (!to.endsWith("index-v1.json")) return;
      globalThis.__lumoraAudiobookElectronHarness.afterRename = null;
      renamed.resolve();
      await finish.promise;
    };
    const storing = harness.invoke(CHANNELS.store, request);
    await renamed.promise;
    await harness.invoke(CHANNELS.revoke, { ownerScope: OWNER_SCOPE });
    await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE });
    finish.resolve();
    assert.deepEqual(await storing, {
      ok: false,
      errorCode: "account_changed",
    });
    assert.equal(await harness.invoke(CHANNELS.exists, request), false);
    assert.deepEqual(
      JSON.parse(await readFile(join(root, "index-v1.json"), "utf8")).entries,
      {},
    );
    assert.deepEqual(await ownerFiles(root), []);
  }

  {
    const root = await mkdtemp(join(tmpdir(), "lumora-audiobook-length-"));
    roots.push(root);
    const bytes = encoder.encode("missing content length");
    const request = requestFor({ bytes, transferId: "missing-length" });
    const harness = createHarness(root, async () =>
      responseFor(bytes, { includeLength: false }),
    );
    await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE });
    const result = await harness.invoke(CHANNELS.store, request);
    assert.equal(result.ok, true);
    assert.equal(result.byteSize, bytes.length);
    assert.equal(result.sha256, hash(bytes));
    assert.equal(harness.progress.at(-1).total, null);
    assert.deepEqual(
      await harness.invoke(CHANNELS.store, {
        ...request,
        transferId: "wrong-origin",
        sourceUrl: request.sourceUrl.replace(
          "https://backend.test",
          "https://evil.example",
        ),
      }),
      { ok: false, errorCode: "invalid_request" },
    );
  }

  {
    const root = await mkdtemp(join(tmpdir(), "lumora-audiobook-publish-"));
    roots.push(root);
    const bytes = encoder.encode("publication must be all or nothing");
    const controlled = controlledResponse(bytes);
    const request = requestFor({ bytes, transferId: "publish-failure" });
    const harness = createHarness(root, async (_url, init) =>
      controlled.response(init?.signal),
    );
    await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE });
    const storing = harness.invoke(CHANNELS.store, request);
    await waitUntil(() => harness.progress.length > 0, "download progress");
    await mkdir(join(root, "index-v1.json"));
    controlled.finish();
    assert.deepEqual(await storing, { ok: false, errorCode: "write_failed" });
    assert.deepEqual(await ownerFiles(root), []);
  }

  for (const enabled of [false, true]) {
    const root = await mkdtemp(join(tmpdir(), "lumora-audiobook-relay-"));
    roots.push(root);
    const bytes = encoder.encode("relayed bytes");
    const harness = createHarness(
      root,
      async () => {
        throw new globalThis.__lumoraAudiobookElectronHarness.PublisherError(
          "network",
        );
      },
      { relayEnabled: enabled, relayFetch: async () => responseFor(bytes) },
    );
    await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE });
    const result = await harness.invoke(CHANNELS.store, requestFor({ bytes }));
    assert.equal(result.ok, enabled);
    assert.equal(
      harness.calls.filter((call) => call.url.includes("/audio?")).length,
      enabled ? 1 : 0,
    );
    if (enabled) {
      assert.equal(result.sha256, hash(bytes));
      assert.equal(harness.calls.at(-1).init.credentials, "omit");
      assert.equal(harness.calls.at(-1).init.redirect, "error");
      assert.equal(
        harness.calls.at(-1).init.headers["Accept-Encoding"],
        "identity",
      );
    } else assert.equal(result.errorCode, "network_failed");
  }

  for (const status of [401, 403, 404, 410, 429, 503]) {
    const root = await mkdtemp(
      join(tmpdir(), "lumora-audiobook-http-fallback-"),
    );
    roots.push(root);
    const bytes = encoder.encode("http fallback");
    const removed = [404, 410].includes(status);
    const harness = createHarness(
      root,
      async () => new Response(null, { status }),
      { relayEnabled: true, relayFetch: async () => responseFor(bytes) },
    );
    await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE });
    const result = await harness.invoke(CHANNELS.store, requestFor({ bytes }));
    assert.equal(result.ok, !removed);
    if (removed) assert.equal(result.errorCode, "source_unavailable");
    assert.equal(
      harness.calls.filter((call) => call.url.includes("/audio?")).length,
      removed ? 0 : 1,
    );
  }

  for (const headers of [
    { "content-length": "999" },
    { "content-length": "0" },
    { "content-encoding": "gzip" },
    { "content-type": "text/html" },
  ]) {
    const root = await mkdtemp(
      join(tmpdir(), "lumora-audiobook-invalid-bytes-"),
    );
    roots.push(root);
    const bytes = encoder.encode("not verified");
    const harness = createHarness(
      root,
      async () =>
        new Response(bytes, {
          headers: { "content-type": "audio/mpeg", ...headers },
        }),
      { relayEnabled: true },
    );
    await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE });
    assert.deepEqual(
      await harness.invoke(CHANNELS.store, requestFor({ bytes })),
      { ok: false, errorCode: "verification_failed" },
    );
    assert.equal(harness.calls.length, 2, "invalid files must not relay");
    assert.deepEqual(await ownerFiles(root), []);
  }

  for (const sourceOverride of [
    { book_id: "another-book" },
    { track_id: "another-track" },
    { source_revision: "f".repeat(64) },
    { relay_url: "https://evil.example/audio?media_token=approved" },
    { relay_url: "https://backend.test/api/private?media_token=approved" },
  ]) {
    const root = await mkdtemp(join(tmpdir(), "lumora-audiobook-capability-"));
    roots.push(root);
    const bytes = encoder.encode("should not download");
    const harness = createHarness(root, async () => responseFor(bytes), {
      sourceOverride,
    });
    await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE });
    assert.deepEqual(
      await harness.invoke(CHANNELS.store, requestFor({ bytes })),
      { ok: false, errorCode: "invalid_request" },
    );
    assert.equal(
      harness.calls.length,
      1,
      "source identity approval must precede publisher I/O",
    );
  }

  {
    const root = await mkdtemp(join(tmpdir(), "lumora-audiobook-orphans-"));
    roots.push(root);
    const ownerHash = hash48(OWNER_SCOPE);
    const directory = join(root, ownerHash);
    await mkdir(directory, { recursive: true });
    const partial = join(directory, ".interrupted.partial");
    const orphan = join(directory, `${"a".repeat(48)}.mp3`);
    const unrelated = join(directory, "notes.txt");
    await Promise.all([
      writeFile(partial, "partial"),
      writeFile(orphan, "orphan"),
      writeFile(unrelated, "leave me"),
    ]);
    const bytes = encoder.encode("unused");
    const request = requestFor({ bytes });
    const harness = createHarness(root, async () => responseFor(bytes));
    await harness.invoke(CHANNELS.admit, { ownerScope: OWNER_SCOPE });
    assert.equal(await harness.invoke(CHANNELS.exists, request), false);
    assert.equal(await exists(partial), false);
    assert.equal(await exists(orphan), false);
    assert.equal(await exists(unrelated), true);
  }
} finally {
  await Promise.all(
    roots.map((root) => rm(root, { recursive: true, force: true })),
  );
  await rm(buildDirectory, { recursive: true, force: true });
}
