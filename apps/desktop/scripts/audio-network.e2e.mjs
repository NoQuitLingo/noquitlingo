// Run after a fresh Desktop build: node apps/desktop/scripts/audio-network.e2e.mjs
// This qualifies the real shell/preload/Chromium path, not an OS PAC/TUN or live publisher.
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import { getElectronTestSandboxArgs } from "./electron-runtime-lib.mjs";

const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const mainEntry = join(desktopRoot, "out/main/index.js");
// Public transport contract; only this partition in the disposable profile gets a proxy.
const PUBLIC_AUDIO_SESSION_PARTITION = "noquitlingo-public-audio";
const publisher = "https://publisher.audio-network.test";
const cdn = "https://cdn.audio-network.test";
const insecurePublisher = "http://publisher.audio-network.test";
const authHeaders = {
  Authorization: "Bearer audio-network-fixture-only",
  "X-NoQuitLingo-Local-Profile-Id": "audio-network-fixture-profile",
};
const timeoutMs = 15_000;

function bounded(promise, label, ms = timeoutMs) {
  let timer;
  return Promise.race([
    promise,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label}: timed out`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function evaluate(target, callback, argument) {
  return bounded(target.evaluate(callback, argument), "Electron evaluation");
}

// Four seconds of deterministic, quiet PCM; Chromium must actually decode this.
function makeWav() {
  const samples = 8_000 * 4;
  const wav = Buffer.alloc(44 + samples * 2);
  wav.write("RIFF", 0);
  wav.writeUInt32LE(wav.length - 8, 4);
  wav.write("WAVEfmt ", 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(8_000, 24);
  wav.writeUInt32LE(16_000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36);
  wav.writeUInt32LE(samples * 2, 40);
  for (let i = 0; i < samples; i++)
    wav.writeInt16LE(((i % 80) - 40) * 24, 44 + i * 2);
  return wav;
}

const wav = makeWav();
const requests = [];
const changed = new EventEmitter();
const unexpected = [];
const tlsFailures = [];
const proxyConnects = [];
const servers = [];
let stage = "setup";
let electronApp;
let testRoot;
let truncatedResponse;

function observe(predicate, label) {
  let listener;
  const result = new Promise((resolve) => {
    listener = () => {
      if (predicate()) resolve();
    };
    changed.on("change", listener);
    listener();
  });
  return bounded(result, label).finally(() => changed.off("change", listener));
}

async function listen(handler, tls) {
  const sockets = new Set();
  const server = tls
    ? https.createServer(tls, handler)
    : http.createServer(handler);
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  servers.push({ server, sockets });
  await bounded(
    new Promise((resolve, reject) => {
      server.once("error", reject);
      server.listen(0, "127.0.0.1", resolve);
    }),
    "fixture listen",
  );
  return `http://127.0.0.1:${server.address().port}`;
}

function record(kind, req, res, url) {
  const entry = { kind, url, headers: req.headers, closed: false };
  requests.push(entry);
  res.once("close", () => {
    entry.closed = true;
    changed.emit("change");
  });
  changed.emit("change");
  return entry;
}

function serveWav(req, res) {
  const headers = {
    "Content-Type": "audio/wav",
    "Accept-Ranges": "bytes",
    "Cache-Control": "no-store",
    ETag: '"audio-network-v1"',
  };
  const range = req.headers.range;
  if (!range) {
    res.writeHead(200, { ...headers, "Content-Length": wav.length });
    res.end(wav);
    return;
  }
  const match = /^bytes=(\d+)-(\d*)$/.exec(range);
  const start = match ? Number(match[1]) : -1;
  const end = match?.[2]
    ? Math.min(Number(match[2]), wav.length - 1)
    : wav.length - 1;
  if (start < 0 || start >= wav.length || start > end) {
    res.writeHead(416, {
      ...headers,
      "Content-Range": `bytes */${wav.length}`,
    });
    res.end();
    return;
  }
  res.writeHead(206, {
    ...headers,
    "Content-Length": end - start + 1,
    "Content-Range": `bytes ${start}-${end}/${wav.length}`,
  });
  res.end(wav.subarray(start, end + 1));
}

async function download(page, request) {
  return bounded(
    page.evaluate(async (request) => {
      const progress = [];
      const result =
        await window.noQuitLingoDesktop.downloadPodcastEpisodeToPath(
          request,
          (value) => progress.push(value),
        );
      return { result, progress };
    }, request),
    "download IPC",
  );
}

async function run() {
  assert(
    existsSync(mainEntry),
    "Build Desktop before running audio network acceptance",
  );
  testRoot = mkdtempSync(join(tmpdir(), "lumoralingo-audio-network-"));
  const userData = join(testRoot, "user-data");
  const appData = join(testRoot, "app-data");
  mkdirSync(userData);
  mkdirSync(appData);

  // Trust only a freshly generated fixture certificate in the disposable audio
  // session. No global certificate bypass or existing key material is used.
  const keyPath = join(testRoot, "publisher.key");
  const certPath = join(testRoot, "publisher.crt");
  const certConfig = join(testRoot, "publisher.cnf");
  writeFileSync(
    certConfig,
    "[req]\nprompt=no\ndistinguished_name=dn\nx509_extensions=ext\n" +
      "[dn]\nCN=publisher.audio-network.test\n" +
      "[ext]\nsubjectAltName=DNS:publisher.audio-network.test,DNS:cdn.audio-network.test\n",
  );
  const certificate = spawnSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-keyout",
      keyPath,
      "-out",
      certPath,
      "-days",
      "1",
      "-config",
      certConfig,
    ],
    { timeout: 30_000, stdio: "pipe" },
  );
  assert.equal(certificate.status, 0, "fixture certificate generation failed");
  const tls = { key: readFileSync(keyPath), cert: readFileSync(certPath) };
  const certificateBody = tls.cert
    .toString()
    .replace(/-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----|\s/g, "");

  const appUrl = await listen((req, res) => {
    const path = new URL(req.url, "http://fixture.invalid").pathname;
    if (path === "/" || path === "/favicon.ico") {
      res.writeHead(200, {
        "Content-Type": "text/html",
        "Cache-Control": "no-store",
      });
      res.end(
        '<!doctype html><title>Audio network acceptance</title><main id="ready">audio-network-ready</main>',
      );
      return;
    }
    if (path === "/noquitlingo-icon-bubble.svg") {
      res.writeHead(200, { "Content-Type": "image/svg+xml" });
      res.end('<svg xmlns="http://www.w3.org/2000/svg"/>');
      return;
    }
    record("backend", req, res, req.url);
    if (path === "/backend/api/podcast/episode/41/download") {
      serveWav(req, res);
    } else if (path === "/backend/api/podcast/episode/42/download") {
      res.writeHead(302, { Location: `${cdn}/credential-redirect.wav` });
      res.end();
    } else if (path === "/backend/api/podcast/episode/44/download") {
      res.writeHead(403, { "X-Podcast-Error-Code": "insecure_audio_source" });
      res.end();
    } else if (path === "/backend/api/podcast/episode/43/download") {
      // A reachable same-origin target distinguishes redirect refusal from DNS failure.
      res.writeHead(302, {
        Location: "/backend/credential-redirect-control.wav",
      });
      res.end();
    } else {
      unexpected.push(`unexpected backend endpoint (${req.method} ${path})`);
      res.writeHead(501);
      res.end();
    }
  });
  const publisherHandler = (req, res) => {
    let url;
    try {
      url = new URL(
        req.url,
        `${req.socket.encrypted ? "https" : "http"}://${req.headers.host}`,
      );
    } catch {
      /* A proxy request must use absolute form. */
    }
    if (
      !url ||
      ![new URL(publisher).host, new URL(cdn).host].includes(url.host)
    ) {
      unexpected.push("unexpected proxy destination");
      res.writeHead(502);
      res.end();
      return;
    }
    record("publisher", req, res, url.href);
    if (url.href === `${publisher}/start.wav`) {
      res.writeHead(302, {
        Location: `${cdn}/final.wav`,
        "Set-Cookie": "redirect_cookie=fixture; Path=/",
      });
      res.end();
    } else if (url.href === `${publisher}/downgrade.wav`) {
      res.writeHead(302, { Location: `${insecurePublisher}/forbidden.wav` });
      res.end();
    } else if (
      url.href === `${cdn}/final.wav` ||
      url.href === `${publisher}/download.wav`
    ) {
      serveWav(req, res);
    } else if (url.href === `${publisher}/slow.wav`) {
      // Hold the body open after positive progress; cancellation must close this socket.
      res.writeHead(200, {
        "Content-Type": "audio/wav",
        "Content-Length": wav.length,
      });
      res.write(wav.subarray(0, 1024));
    } else if (url.href === `${publisher}/truncated.wav`) {
      res.writeHead(200, {
        "Content-Type": "audio/wav",
        "Content-Length": wav.length,
      });
      // The test closes this only after positive renderer IPC progress proves
      // that Chromium and the real file handler received body bytes.
      truncatedResponse = res;
      res.write(wav.subarray(0, 1024));
    } else {
      unexpected.push("unexpected publisher endpoint");
      res.writeHead(501);
      res.end();
    }
  };
  const tlsUrl = await listen(publisherHandler, tls);
  servers.at(-1).server.on("tlsClientError", (error) => {
    tlsFailures.push(error.code || error.name);
  });
  const tlsPort = new URL(tlsUrl).port;
  const proxyUrl = await listen(publisherHandler);
  const proxy = servers.at(-1);
  proxy.server.on("connect", (req, client, head) => {
    proxyConnects.push(req.url);
    if (
      ![`${new URL(publisher).host}:443`, `${new URL(cdn).host}:443`].includes(
        req.url,
      )
    ) {
      unexpected.push("unexpected proxy CONNECT destination");
      client.destroy();
      return;
    }
    const upstream = net.connect(Number(tlsPort), "127.0.0.1", () => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      if (head.length) upstream.write(head);
      client.pipe(upstream).pipe(client);
    });
    proxy.sockets.add(upstream);
    upstream.once("close", () => proxy.sockets.delete(upstream));
    upstream.on("error", () => client.destroy());
    client.on("error", () => upstream.destroy());
    client.on("close", () => upstream.destroy());
  });

  stage = "launch isolated built shell";
  // Do not inherit user-selected Desktop paths, auto-launch, sidecars or updater settings.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        !key.toUpperCase().startsWith("LUMORALINGO_DESKTOP_") &&
        !["ELECTRON_RUN_AS_NODE", "NODE_OPTIONS"].includes(key.toUpperCase()),
    ),
  );
  electronApp = await electron.launch({
    executablePath: process.env.ELECTRON_EXEC_PATH,
    args: [
      ...getElectronTestSandboxArgs(),
      "--disable-gpu",
      "--autoplay-policy=no-user-gesture-required",
      // Even on a machine with wildcard DNS/TUN, these hosts cannot resolve directly.
      "--host-resolver-rules=MAP *.audio-network.test ~NOTFOUND",
      mainEntry,
    ],
    cwd: desktopRoot,
    timeout: 30_000,
    env: {
      ...env,
      LUMORALINGO_DESKTOP_WEB_URL: appUrl,
      LUMORALINGO_DESKTOP_BACKEND_MODE: "off",
      LUMORALINGO_DESKTOP_DICTIONARY_MODE: "off",
      LUMORALINGO_DESKTOP_AUTO_UPDATE: "false",
      LUMORALINGO_DESKTOP_TRAY: "false",
      LUMORALINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
      LUMORALINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
      LUMORALINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
      LUMORALINGO_DESKTOP_USER_DATA_DIR: userData,
      LUMORALINGO_DESKTOP_APP_DATA_DIR: appData,
    },
  });
  const page = await electronApp.firstWindow({ timeout: 30_000 });
  await page.waitForFunction(
    () =>
      document.querySelector("#ready")?.textContent === "audio-network-ready" &&
      !!window.noQuitLingoDesktop,
    null,
    { timeout: timeoutMs },
  );
  const runtime = await evaluate(page, () =>
    window.noQuitLingoDesktop.getRuntimeInfo(),
  );
  assert.equal(runtime.backendMode, "off");
  assert.equal(runtime.appUrl, appUrl);
  const isolatedPaths = await evaluate(electronApp, ({ app }) => ({
    userData: app.getPath("userData"),
    appData: app.getPath("appData"),
  }));
  assert.equal(resolve(isolatedPaths.userData), resolve(userData));
  assert.equal(resolve(isolatedPaths.appData), resolve(appData));

  stage = "proxy and credential isolation";
  const routing = await bounded(
    electronApp.evaluate(
      async ({ session }, config) => {
        const audio = session.fromPartition(config.partition, { cache: false });
        globalThis.audioFixtureTlsChecks = [];
        audio.setCertificateVerifyProc((request, done) => {
          const knownHost = [
            new URL(config.publisher).hostname,
            new URL(config.cdn).hostname,
          ].includes(request.hostname);
          const knownCertificate =
            request.certificate.data.replace(
              /-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----|\s/g,
              "",
            ) === config.certificateBody;
          globalThis.audioFixtureTlsChecks.push({
            knownHost,
            knownCertificate,
            errorCode: request.errorCode,
            fingerprint: request.certificate.fingerprint,
          });
          done(knownHost && knownCertificate ? 0 : -3);
        });
        await audio.setProxy({
          mode: "fixed_servers",
          proxyRules: config.proxyUrl,
        });
        for (const ses of [session.defaultSession, audio]) {
          for (const origin of [config.publisher, config.cdn, config.appUrl]) {
            await ses.cookies.set({
              url: origin,
              name: "app_secret",
              value: "fixture-only",
              path: "/",
            });
          }
        }
        const route = await audio.resolveProxy(`${config.publisher}/start.wav`);
        let resolvesDirectly = true;
        try {
          await audio.resolveHost(new URL(config.publisher).hostname);
        } catch {
          resolvesDirectly = false;
        }
        return { route, resolvesDirectly };
      },
      {
        partition: PUBLIC_AUDIO_SESSION_PARTITION,
        certificateBody,
        proxyUrl,
        publisher,
        cdn,
        appUrl,
      },
    ),
    "configure isolated audio session",
  );
  assert.match(routing.route, /^PROXY 127\.0\.0\.1:/);
  assert.equal(
    routing.resolvesDirectly,
    false,
    "fixture publisher must need proxy-side DNS",
  );

  stage = "real HTMLAudio decode, playback and seek";
  const mediaUrl = await evaluate(
    page,
    (url) => window.noQuitLingoDesktop.createPodcastMediaUrl(url),
    `${publisher}/start.wav`,
  );
  assert.match(mediaUrl, /^noquitlingo-podcast:\/\/audio\//);
  await bounded(
    page.evaluate(async (url) => {
      const audio = document.createElement("audio");
      audio.muted = true;
      audio.preload = "auto";
      window.fixtureAudio = audio;
      document.body.append(audio);
      audio.src = url;
      await audio.play();
    }, mediaUrl),
    "HTMLAudio play",
  );
  await page.waitForFunction(
    () =>
      window.fixtureAudio.currentTime > 0.05 &&
      window.fixtureAudio.readyState >= 2,
    null,
    { timeout: timeoutMs },
  );
  const duration = await evaluate(page, () => {
    window.fixtureAudio.pause();
    return window.fixtureAudio.duration;
  });
  assert(
    Math.abs(duration - 4) < 0.05,
    "HTMLAudio must decode the complete WAV duration",
  );
  await bounded(
    page.evaluate(
      () =>
        new Promise((resolve, reject) => {
          const audio = window.fixtureAudio;
          audio.addEventListener("seeked", () => resolve(), { once: true });
          audio.addEventListener(
            "error",
            () => reject(new Error("fixture seek failed")),
            { once: true },
          );
          audio.currentTime = 2.5;
        }),
    ),
    "HTMLAudio seek",
  );
  assert.equal(
    await evaluate(page, () => window.fixtureAudio.currentTime),
    2.5,
  );
  await evaluate(page, () => window.fixtureAudio.play());
  await page.waitForFunction(
    () => window.fixtureAudio.currentTime > 2.7,
    null,
    { timeout: timeoutMs },
  );

  // A later protocol range must use the selected final URL, without another redirect.
  const redirectsBefore = requests.filter(
    (r) => r.url === `${publisher}/start.wav`,
  ).length;
  assert(redirectsBefore > 0, "playback must traverse the publisher redirect");
  const rangeResult = await bounded(
    page.evaluate(async (url) => {
      const response = await fetch(url, {
        headers: { Range: "bytes=44-75" },
        cache: "no-store",
      });
      return {
        status: response.status,
        contentRange: response.headers.get("content-range"),
        bytes: Array.from(new Uint8Array(await response.arrayBuffer())),
      };
    }, mediaUrl),
    "selected final URL range",
  );
  assert.equal(rangeResult.status, 206);
  assert.equal(rangeResult.contentRange, `bytes 44-75/${wav.length}`);
  assert.deepEqual(Buffer.from(rangeResult.bytes), wav.subarray(44, 76));
  assert.equal(
    requests.filter((r) => r.url === `${publisher}/start.wav`).length,
    redirectsBefore,
  );
  assert(
    requests.some(
      (r) => r.url === `${cdn}/final.wav` && r.headers.range === "bytes=44-75",
    ),
  );
  await evaluate(
    page,
    async (url) => {
      window.fixtureAudio.pause();
      window.fixtureAudio.removeAttribute("src");
      window.fixtureAudio.load();
      window.fixtureAudio.remove();
      await window.noQuitLingoDesktop.releasePodcastMediaUrl(url);
    },
    mediaUrl,
  );

  const request = (id, url, headers) => ({
    transferId: id,
    url,
    headers,
    directoryPath: join(userData, id),
    fileName: "episode.wav",
  });
  const assertSaved = ({ result, progress }, id) => {
    const expectedPath = join(userData, id, "episode.wav");
    assert.equal(result.ok, true, `${id}: download must succeed`);
    assert.equal(result.savedPath, expectedPath);
    assert.deepEqual(readFileSync(expectedPath), wav);
    assert(progress.length > 0, `${id}: preload must deliver progress`);
    assert(
      progress.every(
        (p) =>
          p.transferId === id && p.received >= 0 && p.received <= wav.length,
      ),
    );
    assert.equal(progress.at(-1).received, wav.length);
    assert.equal(progress.at(-1).total, wav.length);
    assert.deepEqual(readdirSync(join(userData, id)), ["episode.wav"]);
  };
  const assertUnpublished = (id) => {
    const directory = join(userData, id);
    assert.deepEqual(
      existsSync(directory) ? readdirSync(directory) : [],
      [],
      `${id}: no final or partial file may remain`,
    );
  };

  stage = "initial HTTP rejection before publisher networking";
  const beforeHttp = requests.length;
  assert.equal(
    await evaluate(
      page,
      (url) => window.noQuitLingoDesktop.createPodcastMediaUrl(url),
      `${insecurePublisher}/forbidden.wav`,
    ),
    null,
  );
  assert.deepEqual(
    (
      await download(
        page,
        request("http-download", `${insecurePublisher}/forbidden.wav`),
      )
    ).result,
    { ok: false, errorCode: "insecure_audio_source" },
  );
  assert.equal(requests.length, beforeHttp);
  assertUnpublished("http-download");

  stage = "visible HTTPS downgrade keeps the explicit policy reason";
  await evaluate(page, () => {
    window.policyFailures = [];
    window.unsubscribePolicy = window.noQuitLingoDesktop.onPodcastMediaFailure(
      (failure) => window.policyFailures.push(failure),
    );
  });
  const downgradeUrl = await evaluate(
    page,
    (url) => window.noQuitLingoDesktop.createPodcastMediaUrl(url),
    `${publisher}/downgrade.wav`,
  );
  assert.match(downgradeUrl, /^noquitlingo-podcast:\/\/audio\//);
  const downgradeStatus = await evaluate(
    page,
    async (url) => (await fetch(url)).status,
    downgradeUrl,
  );
  assert.equal(downgradeStatus, 502);
  await page.waitForFunction(() => window.policyFailures.length === 1);
  assert.deepEqual(await evaluate(page, () => window.policyFailures), [
    { mediaUrl: downgradeUrl, errorCode: "insecure_audio_source" },
  ]);
  assert.equal(
    await evaluate(
      page,
      async (url) => (await fetch(url)).status,
      downgradeUrl,
    ),
    502,
  );
  assert.equal(await evaluate(page, () => window.policyFailures.length), 1);
  await evaluate(
    page,
    async (url) => {
      window.unsubscribePolicy();
      await window.noQuitLingoDesktop.releasePodcastMediaUrl(url);
    },
    downgradeUrl,
  );
  assert.deepEqual(
    (
      await download(
        page,
        request("downgrade-download", `${publisher}/downgrade.wav`),
      )
    ).result,
    { ok: false, errorCode: "insecure_audio_source" },
  );
  assertUnpublished("downgrade-download");
  assert.equal(
    requests.some(
      (entry) => entry.url === `${insecurePublisher}/forbidden.wav`,
    ),
    false,
  );

  stage = "start a slow publisher download";
  await evaluate(
    page,
    (request) => {
      window.slowProgress = [];
      window.slowResult = null;
      void window.noQuitLingoDesktop
        .downloadPodcastEpisodeToPath(request, (p) =>
          window.slowProgress.push(p),
        )
        .then((r) => {
          window.slowResult = r;
        });
    },
    request("cancel-download", `${publisher}/slow.wav`),
  );
  await page.waitForFunction(
    () => window.slowProgress.some((p) => p.received > 0),
    null,
    { timeout: timeoutMs },
  );
  stage = "second publisher download finishes while the first is still open";
  assertSaved(
    await download(
      page,
      request("public-download", `${publisher}/download.wav`),
    ),
    "public-download",
  );
  assert.equal(await evaluate(page, () => window.slowResult), null);

  stage = "active download cancellation and upstream closure";
  assert.equal(
    await evaluate(page, () =>
      window.noQuitLingoDesktop.cancelPodcastEpisodeDownloadToPath({
        transferId: "cancel-download",
      }),
    ),
    true,
  );
  await page.waitForFunction(() => window.slowResult !== null, null, {
    timeout: timeoutMs,
  });
  assert.deepEqual(await evaluate(page, () => window.slowResult), {
    ok: false,
    errorCode: "cancelled",
  });
  await observe(
    () => requests.some((r) => r.url === `${publisher}/slow.wav` && r.closed),
    "cancelled upstream connection closes",
  );
  assertUnpublished("cancel-download");

  stage = "premature upstream closure cannot publish";
  await evaluate(
    page,
    (request) => {
      window.truncatedProgress = [];
      window.truncatedResult = null;
      void window.noQuitLingoDesktop
        .downloadPodcastEpisodeToPath(request, (p) =>
          window.truncatedProgress.push(p),
        )
        .then((r) => {
          window.truncatedResult = r;
        });
    },
    request("truncated-download", `${publisher}/truncated.wav`),
  );
  await page.waitForFunction(
    () => window.truncatedProgress.some((p) => p.received > 0),
    null,
    { timeout: timeoutMs },
  );
  assert(requests.some((r) => r.url === `${publisher}/truncated.wav`));
  assert(
    truncatedResponse,
    "the publisher must have started the truncated body",
  );
  truncatedResponse.destroy();
  await page.waitForFunction(() => window.truncatedResult !== null, null, {
    timeout: timeoutMs,
  });
  assert.equal((await evaluate(page, () => window.truncatedResult)).ok, false);
  assertUnpublished("truncated-download");

  stage = "current backend endpoint authorization";
  const backendBaseUrl = `${appUrl}/backend`;
  await evaluate(
    page,
    (backendBaseUrl) =>
      window.noQuitLingoDesktop.patchSettingsSnapshot({
        backendBaseUrl,
        backendOverrideEnabled: true,
      }),
    backendBaseUrl,
  );
  assert.equal(
    (await evaluate(page, () => window.noQuitLingoDesktop.getRuntimeInfo()))
      .backendBaseUrl,
    backendBaseUrl,
  );
  assertSaved(
    await download(
      page,
      request(
        "backend-download",
        `${backendBaseUrl}/api/podcast/episode/41/download`,
        authHeaders,
      ),
    ),
    "backend-download",
  );
  const backendRequest = requests.find(
    (r) =>
      r.kind === "backend" &&
      r.url === "/backend/api/podcast/episode/41/download",
  );
  assert(backendRequest, "backend fixture must receive the admitted download");
  assert.equal(backendRequest.headers.authorization, authHeaders.Authorization);
  assert.equal(
    backendRequest.headers["x-noquitlingo-local-profile-id"],
    authHeaders["X-NoQuitLingo-Local-Profile-Id"],
  );
  assert.equal(backendRequest.headers.cookie, undefined);

  stage = "backend policy header survives IPC and leaves no audio file";
  assert.deepEqual(
    (
      await download(
        page,
        request(
          "backend-policy",
          `${backendBaseUrl}/api/podcast/episode/44/download`,
          authHeaders,
        ),
      )
    ).result,
    { ok: false, errorCode: "insecure_audio_source" },
  );
  assertUnpublished("backend-policy");

  stage = "reject header-bearing publisher and nonexact backend requests";
  const denied = [
    ["publisher-auth", `${publisher}/forbidden.wav`, authHeaders],
    [
      "wrong-backend-path",
      `${appUrl}/api/podcast/episode/41/download`,
      authHeaders,
    ],
    [
      "backend-query",
      `${backendBaseUrl}/api/podcast/episode/41/download?extra=1`,
      authHeaders,
    ],
    [
      "backend-extra-header",
      `${backendBaseUrl}/api/podcast/episode/41/download`,
      { ...authHeaders, "X-Unapproved": "fixture" },
    ],
  ];
  for (const [id, url, headers] of denied) {
    const before = requests.length;
    assert.equal(
      (await download(page, request(id, url, headers))).result.ok,
      false,
      `${id}: must fail`,
    );
    assert.equal(requests.length, before, `${id}: must fail before networking`);
    assertUnpublished(id);
  }

  stage = "backend redirect refuses credential forwarding";
  for (const episodeId of [42, 43]) {
    const id = `backend-redirect-${episodeId}`;
    const before = requests.length;
    const redirected = await download(
      page,
      request(
        id,
        `${backendBaseUrl}/api/podcast/episode/${episodeId}/download`,
        authHeaders,
      ),
    );
    assert.equal(redirected.result.ok, false);
    assertUnpublished(id);
    assert.equal(
      requests.length,
      before + 1,
      "backend redirects must stop after the admitted endpoint",
    );
    const redirectRequest = requests.at(-1);
    assert.equal(
      redirectRequest.url,
      `/backend/api/podcast/episode/${episodeId}/download`,
    );
    assert.equal(
      redirectRequest.headers.authorization,
      authHeaders.Authorization,
    );
  }
  assert.equal(
    requests.some(
      (r) =>
        r.url === `${cdn}/credential-redirect.wav` ||
        r.url === "/backend/credential-redirect-control.wav",
    ),
    false,
  );

  // Supply DIRECT screening inputs in JS while the real Chromium request still
  // uses the existing isolated HTTPS fixture proxy, never an external network.
  const setPublisherDnsFixture = (cidr, ipv6) =>
    evaluate(
      electronApp,
      ({ session }, { partition, cidr, ipv6 }) => {
        const audio = session.fromPartition(partition, { cache: false });
        audio.resolveProxy = async () => "DIRECT";
        audio.resolveHost = async () => ({
          endpoints: [{ address: "198.18.1.134" }, { address: ipv6 }],
        });
        const key = "LUMORALINGO_DESKTOP_TRUSTED_FAKE_IPV6_CIDR";
        if (cidr === null) delete process.env[key];
        else process.env[key] = cidr;
      },
      { partition: PUBLIC_AUDIO_SESSION_PARTITION, cidr, ipv6 },
    );
  for (const [id, cidr, ipv6] of [
    ["outside-default-fake-ipv6-pool", null, "2001:2:0:1::17f"],
    ["wide-fake-ipv6-override", "2001:2::/48", "2001:2::17f"],
    ["fake-ipv6-override-replaces-default", "2001:2:0:1::/64", "2001:2::17f"],
  ]) {
    stage = id;
    await setPublisherDnsFixture(cidr, ipv6);
    const before = requests.length;
    const { result } = await download(
      page,
      request(id, `${publisher}/download.wav`),
    );
    assert.equal(result.ok, false);
    assert.equal(requests.length, before, "must reject before publisher HTTP");
    assertUnpublished(id);
  }

  for (const [id, cidr, ipv6] of [
    ["overridden-fake-ipv6-pool", "2001:2:0:1::/64", "2001:2:0:1::17f"],
    ["default-mixed-fake-dns", null, "2001:2::17f"],
  ]) {
    stage = id;
    await setPublisherDnsFixture(cidr, ipv6);
    assertSaved(
      await download(page, request(id, `${publisher}/download.wav`)),
      id,
    );
  }

  stage = "fake IPv6 trust does not apply to literal URLs";
  const beforeFakeLiteral = requests.length;
  const fakeLiteral = await download(
    page,
    request("literal-fake-ipv6", "https://[2001:2::17f]/download.wav"),
  );
  assert.equal(fakeLiteral.result.ok, false);
  assert.equal(requests.length, beforeFakeLiteral);
  assertUnpublished("literal-fake-ipv6");

  stage = "all publisher requests omit application credentials";
  const publisherRequests = requests.filter((r) => r.kind === "publisher");
  assert(publisherRequests.length > 0);
  for (const r of publisherRequests) {
    for (const header of [
      "cookie",
      "authorization",
      "proxy-authorization",
      "x-noquitlingo-local-profile-id",
      "referer",
    ]) {
      assert.equal(
        r.headers[header],
        undefined,
        `publisher must omit ${header}`,
      );
    }
  }
  assert.deepEqual(unexpected, [], "fixture received unexpected requests");
}

async function cleanup() {
  let closeError;
  let stopped = true;
  if (electronApp) {
    const child = electronApp.process();
    stopped = child.exitCode !== null || child.signalCode !== null;
    const exited = stopped
      ? Promise.resolve()
      : new Promise((resolve) => child.once("exit", resolve));
    try {
      await bounded(electronApp.close(), "Electron shutdown", 30_000);
      await bounded(exited, "Electron process exit");
      stopped = true;
    } catch (error) {
      closeError = error;
      try {
        if (child.exitCode === null && child.signalCode === null && child.pid) {
          if (process.platform === "win32") {
            const killed = spawnSync(
              "taskkill",
              ["/PID", String(child.pid), "/T", "/F"],
              { windowsHide: true, timeout: 15_000, stdio: "ignore" },
            );
            if (killed.error || killed.status !== 0)
              throw new Error("Owned Electron process termination failed");
          } else if (!child.kill("SIGKILL"))
            throw new Error("Owned Electron process termination failed");
        }
        await bounded(exited, "terminated Electron process exit");
        stopped = true;
      } catch (terminationError) {
        closeError = terminationError;
      }
    }
  }
  const serverResults = await Promise.allSettled(
    servers.map(async ({ server, sockets }) => {
      for (const socket of sockets) socket.destroy();
      await bounded(
        new Promise((resolve) => server.close(resolve)),
        "fixture shutdown",
      );
    }),
  );
  for (const result of serverResults) {
    if (result.status === "rejected") closeError ??= result.reason;
  }
  try {
    if (testRoot && stopped)
      rmSync(testRoot, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      });
  } catch (error) {
    closeError ??= error;
  }
  if (closeError) throw closeError;
}

let failure;
try {
  await run();
} catch (error) {
  failure = { stage, error };
  // Only deterministic fixture metadata; no credentials, bodies or user paths.
  const diagnostics = {
    publisherRequests: requests.filter((entry) => entry.kind === "publisher")
      .length,
    proxyConnects: proxyConnects.length,
    tlsFailures,
  };
  if (electronApp) {
    diagnostics.certificateChecks = await evaluate(
      electronApp,
      () => globalThis.audioFixtureTlsChecks || [],
    ).catch(() => []);
    const page = electronApp.windows()[0];
    if (page)
      diagnostics.media = await evaluate(page, () => ({
        errorCode: window.fixtureAudio?.error?.code,
        readyState: window.fixtureAudio?.readyState,
        networkState: window.fixtureAudio?.networkState,
      })).catch(() => null);
  }
  console.error(`audio-network diagnostics: ${JSON.stringify(diagnostics)}`);
} finally {
  try {
    await cleanup();
  } catch (error) {
    failure ??= { stage: "cleanup", error };
  }
}
if (failure) {
  // Do not dump Chromium launch output, local profile paths, headers or request URLs.
  const credentialFailure = failure.error?.message?.match(
    /^publisher must omit [a-z-]+/,
  )?.[0];
  if (unexpected.length) {
    console.error(
      `audio-network: unexpected fixture requests: ${unexpected.join(", ")}`,
    );
  }
  console.error(
    `audio-network: FAIL ${failure.stage} (${failure.error?.name || "Error"}${credentialFailure ? `: ${credentialFailure}` : ""})`,
  );
  process.exitCode = 1;
} else {
  console.log(
    "audio-network: PASS HTTPS proxy-side DNS; default and overridden fake-IPv6 DNS; isolated credentials; HTMLAudio decode/play/seek; final URL/range; initial HTTP rejection; downgrade policy IPC; exact download/progress; cancel/connection close; truncated cleanup; backend policy/authorization/redirect refusal",
  );
}
