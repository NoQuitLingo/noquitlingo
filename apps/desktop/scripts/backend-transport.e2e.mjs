import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { _electron as electron } from "playwright";

// No CORS middleware on either server: ordinary cross-origin reads must fail.
const requests = [];
const upgrades = [];
const coverPath = "/api/content/delivery/cover/13/cover-thumb";
const pinnedCoverPath = `${coverPath}?v=comic-1`;
const coverHeaders = {
  ETag: `"${"a".repeat(64)}"`,
  "Last-Modified": "Wed, 21 Oct 2015 07:28:00 GMT",
  "Cache-Control": "private, max-age=0",
  "X-NoQuitLingo-Local-Retention": "v1",
  "X-NoQuitLingo-Content-Key": "book-cover/13/cover-thumb",
  "X-NoQuitLingo-Content-Revision": "comic-1",
};
let stream;
function fixture() {
  const server = createServer(async (req, res) => {
    if (req.url === "/") {
      res.writeHead(200, { "Content-Type": "text/html" });
      return res.end("<!doctype html><title>Desktop transport</title>");
    }
    // Renderer polish requests its icon before the first API call. Only the
    // mock backend should try to set the cookie tested below.
    if (req.url === "/noquitlingo-icon-bubble.svg") {
      res.writeHead(204);
      return res.end();
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    requests.push({
      path: req.url,
      headers: req.headers,
      body: Buffer.concat(chunks).toString(),
    });
    if (req.url === "/api/redirect") {
      res.writeHead(307, { Location: `${renderer}/api/escape` });
      return res.end();
    }
    if (req.url === "/api/range") {
      res.writeHead(206, { "Content-Range": "bytes 2-5/8", ETag: '"v1"' });
      return res.end("cdef");
    }
    if (
      (req.url === pinnedCoverPath || req.url === coverPath) &&
      req.headers["if-none-match"] === coverHeaders.ETag
    ) {
      if (req.url === coverPath) res.setHeader("Content-Type", "text/plain");
      res.writeHead(304, coverHeaders);
      return res.end();
    }
    if (req.url === "/api/stream") {
      stream = res;
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      return res.write("data: first\n\n");
    }
    res.writeHead(200, { "Set-Cookie": "server=ignored; Path=/" });
    res.end("ok");
  });
  server.on("upgrade", (req, socket) => {
    upgrades.push(req.headers);
    socket.end("HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n");
  });
  return server;
}
async function listen(server) {
  await new Promise((resolve, reject) =>
    server.once("error", reject).listen(0, "127.0.0.1", resolve),
  );
  return `http://127.0.0.1:${server.address().port}`;
}
const servers = [fixture(), fixture(), fixture()];
const profile = mkdtempSync(join(tmpdir(), "desktop-transport-"));
const [renderer, backend, other] = await Promise.all(servers.map(listen));
let app;
try {
  app = await electron.launch({
    chromiumSandbox: true,
    args: [
      `--user-data-dir=${profile}`,
      join(import.meta.dirname, "../out/main/index.js"),
    ],
    env: {
      ...process.env,
      NOQUITLINGO_DESKTOP_WEB_URL: renderer,
      NOQUITLINGO_DESKTOP_BACKEND_MODE: "off",
      NOQUITLINGO_DESKTOP_DICTIONARY_MODE: "off",
      NOQUITLINGO_DESKTOP_AUTO_UPDATE: "false",
      NOQUITLINGO_DESKTOP_TRAY: "false",
      NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
      NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
      NOQUITLINGO_DESKTOP_APP_DATA_DIR: profile,
      NOQUITLINGO_DESKTOP_USER_DATA_DIR: profile,
    },
  });
  const page = await app.firstWindow();
  await page.waitForURL(`${renderer}/`);
  const bind = (slot, base) =>
    page.evaluate(
      ([key, url]) => window.noQuitLingoDesktop.bindBackend(key, url),
      [slot, base],
    );
  const read = (url, frame = page) =>
    frame.evaluate(async (target) => (await fetch(target)).text(), url);
  const socket = (base, frame = page) =>
    frame.evaluate(
      (origin) =>
        new Promise((resolve) => {
          const connection = new WebSocket(
            `${origin.replace(/^http/, "ws")}/api/aui/ws/ping`,
          );
          connection.onclose = () => resolve();
        }),
      base,
    );
  await assert.rejects(read(`${backend}/api/auth/registration-status`));
  await assert.rejects(bind("active", "file:///private"));
  await assert.rejects(bind("active", renderer));
  await assert.rejects(bind("sign-in", `${backend}/login`));
  const route = await bind("active", backend);
  const preview = await bind("sign-in", other);
  assert.equal(
    await read(`${preview}/api/auth/social/providers?channel=desktop`),
    "ok",
  );
  assert.equal(
    await page.evaluate(async (base) => {
      const response = await fetch(`${base}/api/auth/invitations/check`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ invitation_code: "fixture-invite" }),
      });
      return response.text();
    }, preview),
    "ok",
  );
  await assert.rejects(read(`${preview}/api/auth/invitations/check`));
  await page.evaluate(() => {
    document.cookie = "renderer=private; Path=/";
  });
  const result = await page.evaluate(async (base) => {
    const data = new FormData();
    data.append("file", new Blob(["fixture-content"]), "fixture.txt");
    const upload = await fetch(`${base}/api/upload`, {
      method: "POST",
      credentials: "include",
      body: data,
      headers: {
        Authorization: "Bearer fixture",
        "Idempotency-Key": "action-1",
      },
    });
    await fetch(`${base}/api/chunk`, {
      method: "PUT",
      headers: { "Upload-Offset": "4" },
      body: new Blob(["chunk"]),
    });
    const range = await fetch(`${base}/api/range`, {
      headers: { Range: "bytes=2-5" },
    });
    return [
      upload.status,
      range.status,
      range.headers.get("Content-Range"),
      range.headers.get("ETag"),
      await range.text(),
      document.cookie,
    ];
  }, route);
  assert.deepEqual(result, [
    200,
    206,
    "bytes 2-5/8",
    '"v1"',
    "cdef",
    "renderer=private",
  ]);
  const [upload, chunk, range] = requests.slice(-3);
  assert.match(upload.body, /fixture-content/);
  assert.match(
    upload.headers["content-type"],
    /^multipart\/form-data; boundary=/,
  );
  assert.equal(upload.headers.authorization, "Bearer fixture");
  assert.equal(upload.headers["idempotency-key"], "action-1");
  assert.equal(upload.headers.cookie, undefined);
  assert.equal(upload.headers.origin, undefined);
  assert.equal(chunk.headers["upload-offset"], "4");
  assert.equal(chunk.body, "chunk");
  assert.equal(range.headers.range, "bytes=2-5");

  // Only an omitted MIME may be filled in. An explicit text/plain must
  // still reach the renderer so managed cover validation can reject it.
  for (const [path, mime] of [
    [pinnedCoverPath, "image/webp"],
    [coverPath, "text/plain"],
  ]) {
    const cover = await page.evaluate(
      async ({ url, etag }) => {
        const response = await fetch(url, {
          headers: { "If-None-Match": etag },
        });
        return {
          status: response.status,
          bytes: (await response.arrayBuffer()).byteLength,
          headers: Object.fromEntries(response.headers),
        };
      },
      { url: `${route}${path}`, etag: coverHeaders.ETag },
    );
    assert.equal(cover.status, 304);
    assert.equal(cover.bytes, 0);
    assert.equal(cover.headers["content-type"], mime);
    for (const [name, value] of Object.entries(coverHeaders)) {
      assert.equal(cover.headers[name.toLowerCase()], value);
    }
  }

  // The first event must reach the renderer before the server ends the body.
  const first = await page.evaluate(async (base) => {
    const response = await fetch(`${base}/api/stream`, {
      signal: AbortSignal.timeout(5000),
    });
    const reader = response.body.getReader();
    const { value } = await reader.read();
    await reader.cancel();
    return new TextDecoder().decode(value);
  }, route);
  assert.equal(first, "data: first\n\n");
  if (!stream.closed)
    await once(stream, "close", { signal: AbortSignal.timeout(5000) });
  await assert.rejects(read(`${route}/api/redirect`));
  assert.equal(requests.at(-1).path, "/api/redirect");

  // Load real documents. An iframe's initial empty document inherits the
  // creator's origin and Chromium can attribute its fetches to that creator.
  const child = async (origin) => {
    const element = await page.evaluateHandle((src) => {
      const frame = document.createElement("iframe");
      frame.src = src;
      document.body.append(frame);
      return frame;
    }, origin);
    const frame = await element.asElement().contentFrame();
    await frame.waitForURL(`${origin}/`);
    return frame;
  };
  const frame = await child(renderer);
  const unrelated = await child(other);
  await socket(backend);
  await socket(other);
  await socket(backend, frame);
  assert.deepEqual(
    upgrades.map((h) => h.origin),
    [backend, renderer, renderer],
  );
  assert.equal(upgrades[0].cookie, undefined);
  const count = requests.length;
  await assert.rejects(read(`${route}/api/private`, frame));
  await assert.rejects(read(`${route}/api/private`, unrelated));
  await assert.rejects(read(`${route}/outside`));
  await assert.rejects(
    page.evaluate(
      (url) => fetch(url, { method: "OPTIONS" }),
      `${route}/api/private`,
    ),
  );
  await assert.rejects(read(`${preview}/api/auth/me`));
  await assert.rejects(
    page.evaluate(
      (url) => fetch(url, { headers: { Authorization: "Bearer fixture" } }),
      `${preview}/api/auth/registration-status`,
    ),
  );
  await assert.rejects(
    page.evaluate(
      (url) =>
        fetch(url, {
          headers: { "X-NoQuitLingo-Local-Profile-Id": "fixture" },
        }),
      `${route}/api/private`,
    ),
  );
  await assert.rejects(read(`${route}/api/private?local_profile_id=fixture`));
  await bind("active", other);
  await assert.rejects(read(`${route}/api/private`));
  await assert.rejects(read(`${preview}/api/auth/registration-status`));
  const next = await bind("active", backend);
  await assert.rejects(read(`${route}/api/private`));
  await page.reload();
  await assert.rejects(read(`${next}/api/private`));
  assert.equal(requests.length, count);
  const mounted = await bind("active", `${backend}/learn`);
  assert.equal(await read(`${mounted}/api/check`), "ok");
  assert.equal(requests.at(-1).path, "/learn/api/check");
  // A saved account can switch the active server without changing the
  // connection defaults. Neither those defaults nor a sign-in preview own media.
  await page.evaluate(
    (url) =>
      window.noQuitLingoDesktop.patchSettingsSnapshot({
        backendOverrideEnabled: true,
        backendBaseUrl: url,
      }),
    other,
  );
  await bind("sign-in", other);
  const base = `${backend}/learn`;
  const download = await page.evaluate(
    async ({ base, profile }) => {
      const api = window.noQuitLingoDesktop;
      const podcast = await api.downloadPodcastEpisodeToPath({
        url: `${base}/api/podcast/episode/42/download`,
        transferId: "switched",
        directoryPath: profile,
        fileName: "fixture.mp3",
        headers: { Authorization: "Bearer switched" },
      });
      const ownerScope = JSON.stringify([base, "fixture"]);
      await api.admitAudiobookDownloadOwner({ ownerScope });
      await api.storeAudiobookDownload({
        ownerScope,
        bookId: "book",
        trackId: "track",
        sourceRevision: "a".repeat(64),
        transferId: "chapter",
        sourceUrl: `${base}/api/content/audiobook/books/book/chapters/track/download-source?media_token=fixture`,
      });
      return podcast;
    },
    { base, profile },
  );
  assert.equal(download.ok, true);
  assert.equal(requests.at(-2).headers.authorization, "Bearer switched");
  // The stub is not an audiobook publisher. Only the approval request should reach it.
  assert.equal(
    requests.at(-1).path,
    "/learn/api/content/audiobook/books/book/chapters/track/download-source?media_token=fixture",
  );
  await bind("active", null);
  await assert.rejects(read(`${mounted}/api/check`));
  console.log("Desktop backend transport E2E passed.");
} finally {
  stream?.end();
  await app?.close();
  for (const server of servers) {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  }
  rmSync(profile, { recursive: true, force: true });
}
