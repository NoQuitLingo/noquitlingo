import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createDesktopClientCacheStore } from "../out/main/clientCacheStore.js";
import { createDesktopMediaCacheStore } from "../out/main/mediaCacheStore.js";
import { registerClientCacheIpcHandlers } from "../out/main/clientCacheIpc.js";
import { registerMediaCacheIpcHandlers } from "../out/main/mediaCacheIpc.js";

const prefix = join(tmpdir(), "lumora-cache-clock-");
const directory = mkdtempSync(prefix);
assert.ok(directory.startsWith(prefix));
const originalNow = Date.now;
const now = originalNow();
const scope = JSON.stringify(["https://clock.fixture.test", "account"]);
const handlers = new Map();
let json, media;
const invoke = (kind, method, ...args) =>
  handlers.get(`desktop:${kind}-cache:${method}`)({ trusted: true }, ...args);

try {
  json = await createDesktopClientCacheStore(join(directory, "read.sqlite"));
  media = await createDesktopMediaCacheStore(
    join(directory, "media"),
    (id) => `lumoralingo-cover://${id}`,
  );
  const options = {
    handle: (channel, listener) => handlers.set(channel, listener),
    assertTrusted: (event) => assert.equal(event.trusted, true),
    notifyPeers() {},
  };
  registerClientCacheIpcHandlers({ ...options, getStore: async () => json });
  registerMediaCacheIpcHandlers({ ...options, getStore: async () => media });
  // Only this test's JS clock is frozen. The device/OS clock is never changed.
  Date.now = () => now;
  const payload = '{"title":"Home"}';
  const base = {
    scope,
    key: "home",
    domain: "navigation",
    representation: "home-v1",
    schema: 1,
    payload,
    bytes: Buffer.byteLength(payload),
    accessedAt: now,
  };
  const image = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  const raster = {
    scope,
    key: "b".repeat(64),
    mime: "image/png",
    bytes: image.length,
    accessedAt: now,
  };
  for (const skew of [1, 50, 5000, -1000]) {
    const times = { validatedAt: now + skew, retainUntil: now + skew + 60000 };
    const expectedTime = Math.min(now + skew, now);
    assert.equal(
      (await invoke("client", "commit", { ...base, ...times }, 0)).status,
      "stored",
      `JSON IPC must persist allowed ${skew} ms clock skew`,
    );
    const restored = await invoke("client", "read", scope, base.key);
    assert.equal(restored.entry.validatedAt, expectedTime);
    assert.equal(restored.entry.retainUntil, expectedTime + 60000);
    assert.equal(restored.entry.accessedAt, now);
    assert.equal(
      await invoke("media", "commit", { ...raster, ...times }, image, 0),
      "stored",
      `Media IPC must persist allowed ${skew} ms clock skew`,
    );
    const picture = await invoke("media", "read", scope, raster.key);
    assert.ok(picture.file);
    assert.equal(picture.entry.validatedAt, expectedTime);
    assert.equal(picture.entry.retainUntil, expectedTime + 60000);
    const renewed = { ...picture.entry, ...times, etag: '"renewed"' };
    assert.equal(await invoke("media", "revalidate", renewed, 0), "stored");
    const revalidated = (await invoke("media", "read", scope, raster.key))
      .entry;
    assert.equal(revalidated.validatedAt, expectedTime);
    assert.equal(revalidated.retainUntil, expectedTime + 60000);
    assert.equal(revalidated.etag, '"renewed"');
  }
  const future = { validatedAt: now + 5001, retainUntil: now + 65001 };
  await assert.rejects(
    invoke("client", "commit", { ...base, ...future }, 0),
    /Client cache unavailable/,
  );
  await assert.rejects(
    invoke("media", "commit", { ...raster, ...future }, image, 0),
    /Media cache unavailable/,
  );
  const saved = (await invoke("media", "read", scope, raster.key)).entry;
  await assert.rejects(
    invoke("media", "revalidate", { ...saved, ...future }, 0),
    /Media cache unavailable/,
  );
  // Old, expired responses must not become fresh through clock normalization.
  const expired = { validatedAt: now - 60001, retainUntil: now - 1 };
  assert.equal(
    (await invoke("client", "commit", { ...base, ...expired }, 0)).status,
    "rejected",
  );
  assert.equal(
    await invoke("media", "commit", { ...raster, ...expired }, image, 0),
    "rejected",
  );
  console.log(
    "Desktop cache clock skew: real SQLite JSON/media publication, renewal, strict bounds and retained lifetime passed.",
  );
} finally {
  Date.now = originalNow;
  await json?.close();
  await media?.close();
  assert.ok(directory.startsWith(prefix));
  rmSync(directory, { recursive: true, force: true });
}
