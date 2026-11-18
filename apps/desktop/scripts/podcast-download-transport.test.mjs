import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import * as fs from "node:fs";
import * as fsp from "node:fs/promises";
import path from "node:path";
import {
  loadDesktopTs,
  loadIpcChannels,
} from "./test-helpers/typescript-runtime.mjs";

class AudiobookPublisherError extends Error {
  constructor(kind) {
    super("Publisher failure");
    this.kind = kind;
  }
}
const globals = { URL, AbortController, Buffer, Uint8Array };
const backend = "http://127.0.0.1:31801/service";
const endpoint = `${backend}/api/podcast/episode/12/download`;
const publisher = "https://publisher.example/episode.mp3?signature=secret";
let backendCalls = [];
let publisherCalls = [];
let respond = () => new Response("audio");
const transport = loadDesktopTs(
  "main/podcastDownloadTransport.ts",
  {
    electron: {
      net: {
        fetch: (url, options) => {
          backendCalls.push({ url, options });
          return respond(options.signal);
        },
      },
    },
    "./audiobookPublisherTransport": {
      AudiobookPublisherError,
      fetchPodcastPublisher: async (...args) => {
        publisherCalls.push(args);
        return { response: await respond(args[1]), resolvedUrl: args[0] };
      },
    },
  },
  globals,
);
const { fetchPodcastDownload } = transport;
const controller = new AbortController();
const direct = await fetchPodcastDownload(
  { url: publisher },
  controller.signal,
  backend,
);
assert.equal(await direct.text(), "audio");
assert.equal(publisherCalls.length, 1);
assert.deepEqual(publisherCalls[0], [
  publisher,
  controller.signal,
  undefined,
  null,
]);
assert.equal(backendCalls.length, 0);

await fetchPodcastDownload(
  {
    url: endpoint,
    headers: {
      Authorization: "Bearer test-token",
      "X-Lumora-Local-Profile-Id": "profile-a",
    },
  },
  controller.signal,
  backend,
);
assert.equal(backendCalls.length, 1);
const admitted = backendCalls[0];
assert.equal(admitted.url, endpoint);
assert.equal(admitted.options.signal, controller.signal);
assert.equal(admitted.options.credentials, "omit");
assert.equal(admitted.options.cache, "no-store");
assert.equal(admitted.options.redirect, "error");
assert.equal(admitted.options.method, "GET");
assert.deepEqual(Object.entries(admitted.options.headers), [
  ["authorization", "Bearer test-token"],
  ["x-lumora-local-profile-id", "profile-a"],
]);
await fetchPodcastDownload({ url: endpoint }, controller.signal, `${backend}/`);

respond = () =>
  new Response(null, {
    status: 422,
    headers: { "X-Podcast-Error-Code": "insecure_audio_source" },
  });
await assert.rejects(
  fetchPodcastDownload({ url: endpoint }, controller.signal, backend),
  (error) => error.kind === "insecure_audio_source",
);
respond = () => new Response("audio");

const rejected = [
  { url: publisher, headers: {} },
  { url: publisher, headers: { Authorization: "Bearer secret" } },
  { url: endpoint, headers: { Cookie: "session=secret" } },
  { url: endpoint, headers: { "Accept-Language": "en" } },
  { url: endpoint, headers: { " Authorization": "Bearer secret" } },
  { url: endpoint, headers: { Authorization: "Bearer bad\r\nCookie: secret" } },
  { url: endpoint, headers: { Authorization: "" } },
  {
    url: endpoint,
    headers: { Authorization: "Bearer a", authorization: "Bearer b" },
  },
  { url: endpoint, headers: { "X-Lumora-Local-Profile-Id": "bad\0profile" } },
  { url: endpoint, headers: { Authorization: 12 } },
  { url: endpoint, headers: [] },
  { url: endpoint, headers: null },
  { url: endpoint.replace("/12/", "/0/") },
  { url: endpoint.replace("/12/", "/-1/") },
  { url: endpoint.replace("/12/", "/1.5/") },
  { url: endpoint.replace("/12/", "/01/") },
  { url: `${endpoint}/` },
  { url: `${endpoint}?token=secret` },
  { url: `${endpoint}?` },
  { url: `${endpoint}#fragment` },
  { url: `${endpoint}#` },
  { url: endpoint.replace("127.0.0.1", "user:password@127.0.0.1") },
  { url: endpoint.replace("/service/", "/service-other/") },
  { url: endpoint.replace("/service/", "/") },
  {
    url: endpoint.replace("31801", "31802"),
    headers: { Authorization: "Bearer secret" },
  },
  {
    url: endpoint.replace("127.0.0.1", "localhost"),
    headers: { Authorization: "Bearer secret" },
  },
];
const callsBeforeRejection = backendCalls.length + publisherCalls.length;
for (const request of rejected) {
  await assert.rejects(
    fetchPodcastDownload(request, controller.signal, backend),
    undefined,
    JSON.stringify(request),
  );
}
assert.equal(
  backendCalls.length + publisherCalls.length,
  callsBeforeRejection,
  "Rejected requests never reach either network",
);
const aborted = new AbortController();
aborted.abort();
await assert.rejects(
  fetchPodcastDownload({ url: endpoint }, aborted.signal, backend),
  { name: "AbortError" },
);
assert.equal(backendCalls.length + publisherCalls.length, callsBeforeRejection);
respond = () => Promise.reject(new Error("redirect rejected"));
await assert.rejects(
  fetchPodcastDownload(
    { url: endpoint, headers: { Authorization: "Bearer secret" } },
    controller.signal,
    backend,
  ),
  /redirect rejected/,
);
assert.equal(
  publisherCalls.length,
  1,
  "Backend failures never retry as a publisher",
);

// Exercise real registered IPC handlers and actual temporary files. Only the
// Chromium boundary is stubbed; routing and request sanitizers remain real.
const IPC_CHANNELS = loadIpcChannels();
const handlers = new Map();
const root = fs.mkdtempSync(
  path.join(import.meta.dirname, ".podcast-download-test-"),
);
let allowed = true;
let failOpen = false;
let failWrite = false;
let effectiveBackend = backend;
const fileDialogUtils = loadDesktopTs(
  "main/fileDialogUtils.ts",
  {
    "node:fs": fs,
    "node:path": path,
  },
  { URL },
);
const fileSystem = loadDesktopTs(
  "main/fileSystemIpc.ts",
  {
    electron: {
      ipcMain: { handle: (channel, handler) => handlers.set(channel, handler) },
    },
    "node:fs": fs,
    "node:fs/promises": {
      ...fsp,
      open: async (...args) => {
        if (failOpen === "collision")
          fs.writeFileSync(args[0], "existing file");
        else if (failOpen)
          throw Object.assign(new Error("open failed"), { code: "EACCES" });
        const handle = await fsp.open(...args);
        if (!failWrite) return handle;
        return {
          writeFile: async () => {
            throw Object.assign(new Error("disk full"), { code: "ENOSPC" });
          },
          close: () => handle.close(),
        };
      },
    },
    "node:path": path,
    "../shared/ipc": { IPC_CHANNELS },
    "./localMediaProtocol": {},
    "./fileDialogUtils": fileDialogUtils,
    "./pathSecurity": {},
    "./podcastDownloadTransport": transport,
    "./audiobookPublisherTransport": { AudiobookPublisherError },
  },
  globals,
);
fileSystem.registerFileSystemIpcHandlers({
  getMainWindow: () => null,
  getBackendBaseUrl: () => effectiveBackend,
  assertTrustedIpcSender: () => {},
  isDesktopPathAllowed: (candidate) =>
    allowed && path.resolve(candidate).startsWith(root + path.sep),
  logDesktop: () => {},
});
function sender() {
  const owner = new EventEmitter();
  owner.destroyed = false;
  owner.isDestroyed = () => owner.destroyed;
  owner.progress = [];
  owner.send = (channel, value) => {
    assert.equal(channel, IPC_CHANNELS.podcastDownloadProgress);
    owner.progress.push(value);
    owner.emit("progress", value);
  };
  owner.destroy = () => {
    owner.destroyed = true;
    owner.emit("destroyed");
  };
  return owner;
}
const owner = sender();
const other = sender();
const download = handlers.get(IPC_CHANNELS.downloadPodcastEpisodeToPath);
const cancel = handlers.get(IPC_CHANNELS.cancelPodcastEpisodeDownloadToPath);
let nextId = 0;
const request = (overrides = {}) => ({
  transferId: `transfer-${++nextId}`,
  url: publisher,
  directoryPath: path.join(root, `download-${nextId}`),
  fileName: "episode.mp3",
  ...overrides,
});
const files = (directory) =>
  fs.existsSync(directory) ? fs.readdirSync(directory) : [];
const waitProgress = (owner) =>
  new Promise((resolve) => owner.once("progress", resolve));
function streamingResponse(
  signal,
  {
    chunks = ["abc"],
    length,
    hold = false,
    fail = false,
    onCancel = () => {},
  } = {},
) {
  let index = 0;
  let onAbort;
  const stream = new ReadableStream(
    {
      start(streamController) {
        onAbort = () =>
          streamController.error(new DOMException("Aborted", "AbortError"));
        signal.addEventListener("abort", onAbort, { once: true });
      },
      pull(streamController) {
        if (index < chunks.length) {
          streamController.enqueue(new TextEncoder().encode(chunks[index++]));
        } else if (fail) {
          signal.removeEventListener("abort", onAbort);
          streamController.error(new Error("connection closed"));
        } else if (!hold) {
          signal.removeEventListener("abort", onAbort);
          streamController.close();
        }
      },
      cancel() {
        signal.removeEventListener("abort", onAbort);
        onCancel();
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(stream, {
    headers: length === undefined ? {} : { "content-length": String(length) },
  });
}
try {
  let body;
  respond = (signal) => {
    const response = streamingResponse(signal, {
      chunks: ["abc", "def", "ghi"],
      length: 9,
    });
    body = response.body;
    return response;
  };
  const success = request();
  owner.once("progress", () => {
    assert.equal(
      fs.existsSync(path.join(success.directoryPath, success.fileName)),
      false,
      "No publication while streaming",
    );
    assert.equal(
      fs.readFileSync(
        path.join(success.directoryPath, files(success.directoryPath)[0]),
        "utf8",
      ),
      "abc",
    );
  });
  const saved = await download({ sender: owner }, success);
  assert.equal(saved.ok, true);
  assert.equal(fs.readFileSync(saved.savedPath, "utf8"), "abcdefghi");
  assert.deepEqual(files(success.directoryPath), ["episode.mp3"]);
  assert.equal(body.locked, false);
  assert.equal(owner.progress.at(-1).received, 9);
  assert.equal(owner.progress.at(-1).total, 9);
  assert.equal(owner.listenerCount("destroyed"), 0);

  respond = () =>
    Promise.reject(new AudiobookPublisherError("insecure_audio_source"));
  const insecureRequest = request();
  assert.equal(
    (await download({ sender: owner }, insecureRequest)).errorCode,
    "insecure_audio_source",
  );
  assert.deepEqual(files(insecureRequest.directoryPath), []);

  // Both handlers select their temporary paths before either response arrives.
  // Each successful transfer must retain its own bytes at a distinct final path.
  const waitingDownloads = [];
  respond = () => new Promise((resolve) => waitingDownloads.push(resolve));
  const firstRequest = request();
  const secondRequest = request({ directoryPath: firstRequest.directoryPath });
  const simultaneous = [
    download({ sender: owner }, firstRequest),
    download({ sender: other }, secondRequest),
  ];
  assert.equal(waitingDownloads.length, 2);
  waitingDownloads[0](new Response("first-audio"));
  waitingDownloads[1](new Response("second-audio"));
  const [firstSaved, secondSaved] = await Promise.all(simultaneous);
  assert.equal(firstSaved.ok, true);
  assert.equal(secondSaved.ok, true);
  assert.notEqual(firstSaved.savedPath, secondSaved.savedPath);
  assert.equal(fs.readFileSync(firstSaved.savedPath, "utf8"), "first-audio");
  assert.equal(fs.readFileSync(secondSaved.savedPath, "utf8"), "second-audio");
  assert.equal(files(firstRequest.directoryPath).length, 2);

  for (const options of [
    { chunks: [], length: 0 },
    { chunks: ["abc"], length: 8 },
    { chunks: ["abc"], length: 0 },
    { chunks: ["abc"], fail: true },
  ]) {
    respond = (signal) => {
      const response = streamingResponse(signal, options);
      body = response.body;
      return response;
    };
    const incomplete = request();
    assert.equal(
      (await download({ sender: owner }, incomplete)).errorCode,
      "write_failed",
    );
    assert.deepEqual(files(incomplete.directoryPath), []);
    assert.equal(body.locked, false);
  }

  for (const failure of ["open", "write"]) {
    let networkSignal;
    let cancelledBody = false;
    respond = (signal) => {
      networkSignal = signal;
      body = new ReadableStream(
        {
          pull: (streamController) =>
            streamController.enqueue(new Uint8Array([1, 2, 3])),
          cancel: () => {
            cancelledBody = true;
          },
        },
        { highWaterMark: 0 },
      );
      return new Response(body);
    };
    failOpen = failure === "open";
    failWrite = failure === "write";
    const diskFailure = request();
    assert.equal(
      (await download({ sender: owner }, diskFailure)).errorCode,
      "write_failed",
    );
    assert.equal(networkSignal.aborted, true);
    assert.equal(cancelledBody, true);
    assert.equal(body.locked, false);
    assert.deepEqual(files(diskFailure.directoryPath), []);
    failOpen = failWrite = false;
  }

  failOpen = "collision";
  respond = () => new Response("audio");
  const collision = request();
  assert.equal(
    (await download({ sender: owner }, collision)).errorCode,
    "write_failed",
  );
  const collisionFiles = files(collision.directoryPath);
  assert.equal(collisionFiles.length, 1);
  assert.equal(
    fs.readFileSync(
      path.join(collision.directoryPath, collisionFiles[0]),
      "utf8",
    ),
    "existing file",
    "A failed exclusive open never deletes a file it did not create",
  );
  failOpen = false;

  // Cancellation before headers must reach the transport and settle the IPC.
  let headersStarted;
  const awaitingHeaders = new Promise((resolve) => {
    headersStarted = resolve;
  });
  respond = (signal) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener(
        "abort",
        () => reject(new DOMException("Aborted", "AbortError")),
        { once: true },
      );
      headersStarted();
    });
  const beforeHeadersRequest = request();
  const beforeHeaders = download({ sender: owner }, beforeHeadersRequest);
  await awaitingHeaders;
  assert.equal(
    cancel({ sender: owner }, { transferId: beforeHeadersRequest.transferId }),
    true,
  );
  assert.equal((await beforeHeaders).errorCode, "cancelled");
  assert.deepEqual(files(beforeHeadersRequest.directoryPath), []);

  // Cancel in the final progress callback, after the body has closed but before
  // rename. A complete stream alone must not authorize publication.
  respond = () => new Response("finished");
  const beforePublishRequest = request();
  const cancelAtCompletion = () => {
    if (
      owner.progress.filter(
        (value) => value.transferId === beforePublishRequest.transferId,
      ).length === 2
    ) {
      cancel(
        { sender: owner },
        { transferId: beforePublishRequest.transferId },
      );
    }
  };
  owner.on("progress", cancelAtCompletion);
  assert.equal(
    (await download({ sender: owner }, beforePublishRequest)).errorCode,
    "cancelled",
  );
  owner.removeListener("progress", cancelAtCompletion);
  assert.deepEqual(files(beforePublishRequest.directoryPath), []);

  let rejectedBodyCancelled = false;
  respond = () =>
    new Response(
      new ReadableStream({
        cancel: () => {
          rejectedBodyCancelled = true;
        },
      }),
      { status: 206 },
    );
  const partialStatus = request({ url: endpoint });
  assert.equal(
    (await download({ sender: owner }, partialStatus)).errorCode,
    "write_failed",
  );
  assert.equal(rejectedBodyCancelled, true);
  assert.deepEqual(files(partialStatus.directoryPath), []);

  // Duplicate IDs cannot overwrite an existing transfer's controller, and only
  // its sender can cancel it. Reusing the ID after settlement is admitted.
  respond = (signal) => streamingResponse(signal, { hold: true });
  const pendingRequest = request();
  const progressed = waitProgress(owner);
  const pending = download({ sender: owner }, pendingRequest);
  await progressed;
  for (const duplicateOwner of [owner, other]) {
    assert.equal(
      (await download({ sender: duplicateOwner }, pendingRequest)).errorCode,
      "invalid_request",
    );
  }
  assert.equal(
    cancel({ sender: other }, { transferId: pendingRequest.transferId }),
    false,
  );
  assert.equal(
    cancel({ sender: owner }, { transferId: pendingRequest.transferId }),
    true,
  );
  assert.equal((await pending).errorCode, "cancelled");
  assert.deepEqual(files(pendingRequest.directoryPath), []);
  assert.equal(
    cancel({ sender: owner }, { transferId: pendingRequest.transferId }),
    false,
  );
  respond = () => new Response("retry");
  assert.equal((await download({ sender: owner }, pendingRequest)).ok, true);

  respond = (signal) => streamingResponse(signal, { hold: true });
  const destroyedRequest = request();
  const destructionProgress = waitProgress(owner);
  const destroyed = download({ sender: owner }, destroyedRequest);
  await destructionProgress;
  const survivingRequest = request();
  const survivorProgress = waitProgress(other);
  const survivor = download({ sender: other }, survivingRequest);
  await survivorProgress;
  owner.destroy();
  assert.equal((await destroyed).errorCode, "cancelled");
  assert.equal(
    cancel({ sender: other }, { transferId: survivingRequest.transferId }),
    true,
    "Destroying another sender preserves this sender's transfer",
  );
  assert.equal((await survivor).errorCode, "cancelled");
  assert.deepEqual(files(destroyedRequest.directoryPath), []);
  assert.equal(owner.listenerCount("destroyed"), 0);
  assert.equal(
    (await download({ sender: owner }, request())).errorCode,
    "invalid_request",
  );

  const callsBeforeDenied = backendCalls.length + publisherCalls.length;
  allowed = false;
  assert.equal(
    (await download({ sender: other }, request())).errorCode,
    "invalid_request",
  );
  allowed = true;
  assert.equal(backendCalls.length + publisherCalls.length, callsBeforeDenied);
  for (const headers of [
    { Cookie: "" },
    { Authorization: "bad\r\nheader" },
    {},
  ]) {
    assert.equal(
      (await download({ sender: other }, request({ headers }))).errorCode,
      "write_failed",
    );
  }
  assert.equal(
    backendCalls.length + publisherCalls.length,
    callsBeforeDenied,
    "IPC must not drop invalid supplied headers before authorization",
  );

  effectiveBackend = "http://127.0.0.1:31802/changed";
  respond = () => new Response("backend-audio");
  const changedEndpoint = `${effectiveBackend}/api/podcast/episode/3/download`;
  const backendSaved = await download(
    { sender: other },
    request({
      url: changedEndpoint,
      headers: { Authorization: "Bearer current" },
    }),
  );
  assert.equal(backendSaved.ok, true);
  assert.equal(backendCalls.at(-1).url, changedEndpoint);
  assert.equal(
    backendCalls.at(-1).options.headers.authorization,
    "Bearer current",
  );
  assert.equal(
    fs.readFileSync(backendSaved.savedPath, "utf8"),
    "backend-audio",
  );
  assert.equal(other.listenerCount("destroyed"), 0);
  console.log("Podcast download transport and file IPC contracts passed");
} finally {
  fs.rmSync(root, { recursive: true, force: true });
}
