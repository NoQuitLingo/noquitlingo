import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { runInNewContext } from "node:vm";
import { createDesktopClientCacheStore } from "../out/main/clientCacheStore.js";
import { registerClientCacheIpcHandlers } from "../out/main/clientCacheIpc.js";
import { createDesktopMediaFiles } from "../out/main/mediaCacheFiles.js";
import { createDesktopMediaCacheStore } from "../out/main/mediaCacheStore.js";
import { registerMediaCacheIpcHandlers } from "../out/main/mediaCacheIpc.js";
import {
  respondWithCachedCover,
  cachedCoverUrl,
} from "../out/main/mediaCacheProtocol.js";

const directory = mkdtempSync(join(tmpdir(), "lumora-desktop-cache-test-"));
const databasePath = join(directory, "cache", "client-read.sqlite");
const scope = JSON.stringify(["https://fixture.test/lumora", "account-a"]);
const handlers = new Map();
const notifications = [];
let store;
let mediaStore;
let opens = 0;
let checks = 0;
const event = { trusted: true };
registerClientCacheIpcHandlers({
  handle: (channel, listener) => handlers.set(channel, listener),
  assertTrusted: (sender) => {
    checks++;
    assert.equal(sender.trusted, true, "untrusted sender");
  },
  getStore: async () => {
    opens++;
    return store;
  },
  notifyPeers: (_event, change) => notifications.push(change),
});
const invoke = (method, ...args) =>
  handlers.get(`desktop:client-cache:${method}`)(event, ...args);
const now = Date.now();
const entry = {
  scope,
  key: "home",
  domain: "navigation",
  representation: "home-v1",
  schema: 1,
  payload: '{"title":"Home"}',
  bytes: 16,
  validatedAt: now,
  accessedAt: now,
  retainUntil: now + 60_000,
  etag: '"v1"',
};

try {
  // Execute the built sandbox preload, then route its real IPC call through
  // the registered main handler. Do not infer forwarding from source text.
  let preloadApi;
  const ipcCalls = [];
  runInNewContext(
    await readFile(new URL("../out/preload/index.js", import.meta.url), "utf8"),
    {
      require: (name) => {
        assert.equal(name, "electron");
        return {
          contextBridge: {
            exposeInMainWorld: (_name, api) => {
              preloadApi = api;
            },
          },
          ipcRenderer: {
            invoke: (channel, ...args) => {
              ipcCalls.push({ channel, args });
              return handlers.get(channel)(event, ...args);
            },
          },
        };
      },
      process: { platform: process.platform },
    },
  );
  const mediaRoot = join(directory, "cache", "cover-files");
  const mediaFiles = await createDesktopMediaFiles(
    mediaRoot,
    (id) => `lumoralingo-media://test-cover/${id}`,
  );
  const image = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  const imageId = await mediaFiles.publish(image, "image/png");
  assert.match(imageId, /^[a-f0-9]{32}\.image$/);
  assert.deepEqual(
    new Uint8Array(await readFile(join(mediaRoot, imageId))),
    image,
  );
  assert.deepEqual(await mediaFiles.list(), [imageId]);
  assert.equal((await mediaFiles.open(imageId)).bytes, image.byteLength);
  assert.equal(
    (await mediaFiles.open(imageId)).uri,
    `lumoralingo-media://test-cover/${imageId}`,
  );
  await writeFile(join(mediaRoot, "user-audio.mp3"), "retain");
  await assert.rejects(
    mediaFiles.open("../user-audio.mp3"),
    /Media cache unavailable/,
  );
  await assert.rejects(
    mediaFiles.remove("user-audio.mp3"),
    /Media cache unavailable/,
  );
  await assert.rejects(
    mediaFiles.matches("../user-audio.mp3", image),
    /Media cache unavailable/,
  );
  await assert.rejects(
    mediaFiles.publish(
      new TextEncoder().encode('{"error":"private"}'),
      "image/png",
    ),
    /Media cache unavailable/,
  );
  assert.deepEqual(await mediaFiles.list(), [imageId]);
  await mediaFiles.remove(imageId);
  await mediaFiles.remove(imageId);
  assert.equal(await mediaFiles.open(imageId), null);
  assert.equal(
    await readFile(join(mediaRoot, "user-audio.mp3"), "utf8"),
    "retain",
  );
  const mediaStoreRoot = join(directory, "cache", "indexed-media");
  mediaStore = await createDesktopMediaCacheStore(
    mediaStoreRoot,
    (id) => `lumoralingo-media://test-cover/${id}`,
  );
  const mediaEntry = {
    scope,
    key: "a".repeat(64),
    mime: "image/png",
    bytes: image.length,
    validatedAt: now,
    accessedAt: now,
    retainUntil: now + 60_000,
    etag: '"cover-1"',
  };
  assert.equal(await mediaStore.commit(mediaEntry, image, 0, now), "stored");
  await mediaStore.close();
  mediaStore = undefined;
  mediaStore = await createDesktopMediaCacheStore(
    mediaStoreRoot,
    (id) => `lumoralingo-media://test-cover/${id}`,
  );
  const restoredMedia = await mediaStore.read(scope, mediaEntry.key, now);
  assert.equal(restoredMedia.entry.etag, '"cover-1"');
  assert.equal(restoredMedia.file.bytes, image.length);
  restoredMedia.file.release();
  // A stale cover's 200 validation can contain identical bytes. Keep the
  // original opaque URI rather than making the painted image decode twice.
  const refreshedAt = now + 1;
  assert.equal(
    await mediaStore.commit(
      {
        ...mediaEntry,
        validatedAt: refreshedAt,
        retainUntil: refreshedAt + 60_000,
      },
      image,
      0,
      refreshedAt,
    ),
    "stored",
  );
  const refreshedMedia = await mediaStore.read(
    scope,
    mediaEntry.key,
    refreshedAt,
  );
  assert.equal(refreshedMedia.entry.validatedAt, refreshedAt);
  assert.equal(
    refreshedMedia.entry.fileId,
    restoredMedia.entry.fileId,
    "unchanged cover bytes must keep the same opaque file identity",
  );
  assert.equal(refreshedMedia.file.uri, restoredMedia.file.uri);
  refreshedMedia.file.release();
  let mediaOpens = 0;
  const mediaNotifications = [];
  registerMediaCacheIpcHandlers({
    notifyPeers: (_event, change) => mediaNotifications.push(change),
    handle: (channel, listener) => handlers.set(channel, listener),
    assertTrusted: (sender) =>
      assert.equal(sender.trusted, true, "untrusted sender"),
    getStore: async () => {
      mediaOpens++;
      return mediaStore;
    },
  });
  const invokeMedia = (method, ...args) =>
    handlers.get(`desktop:media-cache:${method}`)(event, ...args);
  const ipcImage = await invokeMedia("read", scope, mediaEntry.key);
  assert.equal(ipcImage.entry.etag, mediaEntry.etag);
  assert.equal(
    "release" in ipcImage.file,
    false,
    "IPC does not serialize functions",
  );
  const beforeInvalidMedia = mediaOpens;
  for (const [method, args] of [
    ["read", ["arbitrary-scope.sqlite", mediaEntry.key]],
    ["read", [scope, "../secret"]],
    ["commit", [{ ...mediaEntry, bytes: -1 }, image, 0]],
    ["commit", [{ ...mediaEntry, retainUntil: now + 1e12 }, image, 0]],
    ["commit", [mediaEntry, Array.from(image), 0]],
    ["commit", [mediaEntry, image, -1]],
    [
      "revalidate",
      [{ ...restoredMedia.entry, fileId: "../business.sqlite" }, 0],
    ],
    ["invalidate", ["../business.sqlite"]],
    ["invalidate", [scope, "../cover"]],
    ["invalidate", [scope, mediaEntry.key, "raw-error"]],
  ])
    await assert.rejects(
      invokeMedia(method, ...args),
      /Media cache unavailable/,
    );
  assert.equal(mediaOpens, beforeInvalidMedia);
  assert.equal(mediaNotifications.length, 0);
  await assert.rejects(
    handlers.get("desktop:media-cache:read")(
      { trusted: false },
      scope,
      mediaEntry.key,
    ),
    /untrusted sender/,
  );
  const coverRequestUrl = cachedCoverUrl(restoredMedia.entry.fileId);
  const filesRoot = join(mediaStoreRoot, "files");
  const coverResponse = await respondWithCachedCover(
    new Request(coverRequestUrl),
    filesRoot,
  );
  assert.equal(coverResponse.status, 200);
  assert.equal(coverResponse.headers.get("content-type"), "image/png");
  assert.equal(coverResponse.headers.get("cache-control"), "no-store");
  assert.deepEqual(new Uint8Array(await coverResponse.arrayBuffer()), image);
  for (const origin of [
    "http://127.0.0.1:5173",
    "https://foreign.test",
    "null",
  ]) {
    const sampled = await respondWithCachedCover(
      new Request(coverRequestUrl, { headers: { Origin: origin } }),
      filesRoot,
      "http://127.0.0.1:5173",
    );
    assert.equal(sampled.status, 200);
    assert.equal(
      sampled.headers.get("access-control-allow-origin"),
      origin === "http://127.0.0.1:5173" ? origin : null,
    );
  }
  for (const url of [
    "lumoralingo-cover://image/../business.sqlite",
    `${coverRequestUrl}?path=secret`,
    coverRequestUrl.replace("://image/", "://audio/"),
    "file:///business.sqlite",
  ])
    assert.equal(
      (await respondWithCachedCover(new Request(url), filesRoot)).status,
      404,
    );
  await invokeMedia("invalidate", scope, mediaEntry.key, "forbidden");
  assert.deepEqual(mediaNotifications, [
    { scope, key: mediaEntry.key, reason: "forbidden" },
  ]);
  assert.equal((await mediaStore.read(scope, mediaEntry.key, now)).entry, null);
  assert.equal(
    (await respondWithCachedCover(new Request(coverRequestUrl), filesRoot))
      .status,
    404,
  );
  assert.equal(await mediaStore.commit(mediaEntry, image, 0, now), "obsolete");
  assert.equal((await mediaStore.read(scope, mediaEntry.key, now)).file, null);
  // Content equality is scoped by indexed entity, not a global file hash.
  const nextGeneration = (await mediaStore.read(scope, mediaEntry.key, now))
    .generation;
  assert.equal(
    await mediaStore.commit(mediaEntry, image, nextGeneration, now),
    "stored",
  );
  const original = await mediaStore.read(scope, mediaEntry.key, now);
  const replacement = image.slice();
  replacement[replacement.length - 1] = 1;
  assert.equal(
    await mediaStore.commit(mediaEntry, replacement, nextGeneration, now),
    "stored",
  );
  const changed = await mediaStore.read(scope, mediaEntry.key, now);
  assert.notEqual(
    changed.entry.fileId,
    original.entry.fileId,
    "same size is not content equality",
  );
  assert.deepEqual(
    new Uint8Array(await readFile(join(filesRoot, changed.entry.fileId))),
    replacement,
  );
  const otherAccount = JSON.stringify([
    "https://fixture.test/lumora",
    "account-b",
  ]);
  for (const [otherScope, otherKey] of [
    [otherAccount, mediaEntry.key],
    [scope, "b".repeat(64)],
  ]) {
    const snapshot = await mediaStore.read(otherScope, otherKey, now);
    assert.equal(
      await mediaStore.commit(
        { ...mediaEntry, scope: otherScope, key: otherKey },
        replacement,
        snapshot.generation,
        now,
      ),
      "stored",
    );
    assert.notEqual(
      (await mediaStore.read(otherScope, otherKey, now)).entry.fileId,
      changed.entry.fileId,
    );
  }
  // A missing or same-size corrupted cached file must be repaired, not reused.
  await writeFile(join(filesRoot, changed.entry.fileId), image);
  assert.equal(
    await mediaStore.commit(mediaEntry, replacement, nextGeneration, now),
    "stored",
  );
  const repaired = await mediaStore.read(scope, mediaEntry.key, now);
  assert.notEqual(repaired.entry.fileId, changed.entry.fileId);
  rmSync(join(filesRoot, repaired.entry.fileId));
  assert.equal(
    await mediaStore.commit(mediaEntry, replacement, nextGeneration, now),
    "stored",
  );
  const recreated = await mediaStore.read(scope, mediaEntry.key, now);
  assert.notEqual(recreated.entry.fileId, repaired.entry.fileId);
  assert.deepEqual(
    new Uint8Array(await readFile(join(filesRoot, recreated.entry.fileId))),
    replacement,
  );
  await mediaStore.close();
  mediaStore = undefined;
  // No Python process or backend is part of this owner / IPC test.
  store = await createDesktopClientCacheStore(databasePath);
  assert.equal((await invoke("commit", entry, 0)).status, "stored");
  await store.close();
  store = await createDesktopClientCacheStore(databasePath);
  assert.equal(
    (await invoke("read", scope, "home")).entry.payload,
    entry.payload,
  );
  assert.deepEqual(await invoke("usage", scope), { entries: 1, bytes: 16 });
  const otherScope = JSON.stringify([
    "https://fixture.test/lumora",
    "account-b",
  ]);
  assert.equal(
    (await invoke("commit", { ...entry, key: "ocr", domain: "ocr-result" }, 0))
      .status,
    "stored",
  );
  assert.equal(
    (await invoke("commit", { ...entry, scope: otherScope }, 0)).status,
    "stored",
  );
  assert.deepEqual(await invoke("usage"), { entries: 3, bytes: 48 });
  assert.deepEqual(await invoke("usage", undefined, ["navigation"]), {
    entries: 2,
    bytes: 32,
  });
  assert.deepEqual(
    await preloadApi.clientCache.usage(scope, ["navigation", "ocr-result"]),
    { entries: 2, bytes: 32 },
  );
  assert.deepEqual(ipcCalls.at(-1), {
    channel: "desktop:client-cache:usage",
    args: [scope, ["navigation", "ocr-result"]],
  });
  assert.deepEqual(await invoke("usage", scope, ["ocr-result", "ocr-result"]), {
    entries: 1,
    bytes: 16,
  });
  assert.deepEqual(await invoke("usage", scope, ["statistics"]), {
    entries: 0,
    bytes: 0,
  });
  assert.deepEqual(await invoke("usage", scope, []), { entries: 0, bytes: 0 });
  assert.deepEqual(await invoke("usage", undefined, []), {
    entries: 0,
    bytes: 0,
  });

  await invoke("invalidate", scope, ["navigation"]);
  assert.deepEqual(notifications, [
    { scope, domains: ["navigation"], reason: undefined },
  ]);
  await invoke("invalidate", scope, ["navigation"], "forbidden");
  assert.deepEqual(notifications[1], {
    scope,
    domains: ["navigation"],
    reason: "forbidden",
  });
  assert.equal((await invoke("commit", entry, 0)).status, "obsolete");
  assert.equal((await invoke("read", scope, "home")).entry, null);
  assert.deepEqual(await invoke("usage", scope, ["ocr-result"]), {
    entries: 1,
    bytes: 16,
  });
  assert.deepEqual(await invoke("usage", otherScope, ["navigation"]), {
    entries: 1,
    bytes: 16,
  });

  // A refresh must carry its semantics through preload/main to SQLite. It
  // fences old writes and removes temporary rows, but keeps approved bytes.
  const retainedEtag = `"${"a".repeat(64)}"`;
  const retained = {
    ...entry,
    key: "retained-chapter",
    domain: "reading-core",
    retainUntil: entry.validatedAt,
    etag: retainedEtag,
    retention: {
      kind: "revision",
      key: "fixture/chapter",
      revision: "r1",
      etag: retainedEtag,
    },
  };
  const retainedGeneration = (await invoke("read", scope, retained.key))
    .generation;
  assert.equal(
    (await invoke("commit", retained, retainedGeneration)).status,
    "stored",
  );
  const temporary = {
    ...entry,
    key: "temporary-chapter",
    domain: "reading-core",
  };
  assert.equal(
    (await invoke("commit", temporary, retainedGeneration)).status,
    "stored",
  );
  await preloadApi.clientCache.invalidate(
    scope,
    ["reading-core"],
    undefined,
    "refresh",
  );
  const refreshed = await preloadApi.clientCache.read(scope, retained.key);
  assert.equal(refreshed.entry.validatedAt, entry.validatedAt);
  assert.equal(refreshed.entry.needsRevalidation, true);
  assert.equal((await invoke("read", scope, temporary.key)).entry, null);
  assert.equal(
    (await invoke("commit", retained, retainedGeneration)).status,
    "obsolete",
  );
  // Both projections must preserve the flag; successful validation clears it.
  assert.equal(
    (await preloadApi.clientCache.commit(refreshed.entry, refreshed.generation))
      .status,
    "stored",
  );
  assert.equal(
    (await invoke("read", scope, retained.key)).entry.needsRevalidation,
    true,
  );
  assert.equal(
    (await invoke("commit", retained, refreshed.generation)).status,
    "stored",
  );
  assert.notEqual(
    (await invoke("read", scope, retained.key)).entry.needsRevalidation,
    true,
  );
  await preloadApi.clientCache.invalidate(
    scope,
    ["reading-core"],
    "forbidden",
    "refresh",
  );
  assert.equal((await invoke("read", scope, retained.key)).entry, null);

  const openedBeforeBadRequests = opens;
  for (const [method, args] of [
    ["read", ["arbitrary-path.sqlite", "home"]],
    ["read", [scope, "x".repeat(4097)]],
    ["commit", [{ ...entry, domain: "unknown" }, 1]],
    ["commit", [{ ...entry, payload: "x".repeat(1024 * 1024 + 1) }, 1]],
    ["commit", [{ ...entry, bytes: -1 }, 1]],
    ["commit", [{ ...entry, needsRevalidation: "true" }, 1]],
    ["commit", [{ ...entry, retainUntil: now + 1e12 }, 1]],
    ["commit", [entry, -1]],
    ["invalidate", [scope, ["business-data"]]],
    ["invalidate", [scope, ["navigation"], "arbitrary-reason"]],
    ["usage", ["arbitrary-path.sqlite"]],
    ["usage", [scope, ["business-data"]]],
    ["usage", [scope, "navigation"]],
    ["usage", [scope, null]],
    ["usage", [scope, [null]]],
    ["usage", [scope, new Array(1)]],
    ["usage", [scope, ["__proto__"]]],
    ["usage", [scope, new Array(100).fill("navigation")]],
  ]) {
    await assert.rejects(invoke(method, ...args), /Client cache unavailable/);
  }
  assert.equal(
    opens,
    openedBeforeBadRequests,
    "reject malformed requests before opening storage",
  );
  for (const method of ["read", "commit", "invalidate", "usage"]) {
    await assert.rejects(
      handlers.get(`desktop:client-cache:${method}`)(
        { trusted: false },
        scope,
        "home",
      ),
      /untrusted sender/,
    );
  }
  assert.equal(opens, openedBeforeBadRequests);
  assert.ok(checks >= 18, "every IPC operation checks its sender");

  await store.close();
  store = undefined;
  const db = new DatabaseSync(databasePath);
  try {
    assert.equal(
      db.prepare("PRAGMA integrity_check").get().integrity_check,
      "ok",
    );
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(db.prepare("PRAGMA journal_mode").get().journal_mode, "wal");
    console.log(
      `Desktop client cache: persistence, IPC bounds and isolation passed (SQLite ${db.prepare("SELECT sqlite_version() AS version").get().version}).`,
    );
  } finally {
    db.close();
  }
} finally {
  await mediaStore?.close();
  await store?.close();
  rmSync(directory, { recursive: true, force: true });
}
