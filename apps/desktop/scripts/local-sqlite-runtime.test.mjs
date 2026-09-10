import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

// A packaged-Python test, not a renderer or Electron identity/restore test.
const desktopRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const binary = join(
  desktopRoot,
  "resources/backend",
  process.platform === "win32"
    ? "lumoralingo-backend.exe"
    : "lumoralingo-backend",
);
assert.ok(
  existsSync(binary),
  "Build the sidecar before running its Local-Only gate",
);
const directory = mkdtempSync(join(tmpdir(), "lumora-local-sqlite-gate-"));
const databasePath = join(directory, "business.sqlite");
const contentRoot = join(directory, "content");
mkdirSync(contentRoot);
const profileId = "local_profile_sqlite_gate";
let child = null;
let logs = "";
let startupLogs = "";

const server = net.createServer();
server.listen(0, "127.0.0.1");
await once(server, "listening");
const port = server.address().port;
await new Promise((done) => server.close(done));
const origin = `http://127.0.0.1:${port}`;

async function stop() {
  if (!child) return;
  const current = child;
  child = null;
  if (current.exitCode !== null || current.signalCode !== null) return;
  const exited = once(current, "close");
  if (process.platform === "win32") {
    // The PID is exclusively the child this test spawned. Kill its one-file
    // bootloader tree too, then release handles before cleaning our temp root.
    const killer = spawn(
      "taskkill",
      ["/pid", String(current.pid), "/t", "/f"],
      {
        windowsHide: true,
        stdio: "ignore",
      },
    );
    await once(killer, "close");
  } else {
    current.kill("SIGTERM");
  }
  await Promise.race([
    exited,
    delay(15_000).then(() => {
      throw new Error("Isolated sidecar did not stop");
    }),
  ]);
}

async function start() {
  // Do not inherit app database URLs, account/provider secrets or production
  // settings. Everything persistent in this subprocess is disposable test data.
  const environment = {};
  for (const key of [
    "PATH",
    "Path",
    "SystemRoot",
    "TEMP",
    "TMP",
    "USERPROFILE",
    "APPDATA",
    "LOCALAPPDATA",
    "HOME",
  ]) {
    if (process.env[key]) environment[key] = process.env[key];
  }
  child = spawn(binary, [], {
    cwd: directory,
    windowsHide: true,
    env: {
      ...environment,
      DATABASE_URL: `sqlite+aiosqlite:///${databasePath.replaceAll("\\", "/")}`,
      LUMORALINGO_LOCAL_DATABASE_PATH: databasePath,
      LUMORALINGO_LOCAL_PROFILE_ID: profileId,
      LUMORALINGO_DESKTOP_BACKEND_HOST: "127.0.0.1",
      LUMORALINGO_DESKTOP_BACKEND_PORT: String(port),
      CONTENT_ROOT: contentRoot,
      CACHE_BACKEND: "memory",
      DICTIONARY_QUERY_MODE: "remote",
      DICTIONARY_SERVICE_MANAGED: "false",
      DICTIONARY_SERVICE_BASE_URL: "http://127.0.0.1:1",
      PODCAST_AUTO_REFRESH_ENABLED: "false",
      CONTENT_OCR_PROVIDER: "disabled",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.on("error", (error) => {
    logs += `spawn error: ${error.message}`;
  });
  for (const stream of [child.stdout, child.stderr]) {
    stream.on("data", (chunk) => {
      startupLogs = (startupLogs + chunk.toString()).slice(0, 64_000);
      logs = (logs + chunk.toString()).slice(-12_000);
    });
  }
  const until = Date.now() + 90_000;
  while (Date.now() < until) {
    if (child.exitCode !== null || child.signalCode !== null) break;
    try {
      const response = await fetch(`${origin}/readyz`, {
        signal: AbortSignal.timeout(2_000),
      });
      if (response.ok) return;
    } catch {
      /* Startup extraction/listen is still pending. */
    }
    await delay(300);
  }
  throw new Error(`Isolated Local-Only backend failed readiness\n${logs}`);
}

async function request(path, options = {}) {
  const response = await fetch(`${origin}${path}`, {
    ...options,
    headers: {
      "X-Lumora-Local-Profile-Id": profileId,
      "Content-Type": "application/json",
      ...options.headers,
    },
    signal: AbortSignal.timeout(10_000),
  });
  assert.equal(
    response.status,
    200,
    `${path}: HTTP ${response.status}\n${logs}`,
  );
  return response.json();
}

try {
  // The development interpreter creates only synthetic input bytes. All
  // indexing, spawned workers and HTTP reads below use the frozen binary.
  const seeded = spawnSync(
    "uv",
    [
      "run",
      "--no-sync",
      "python",
      "scripts/seed_mobile_e2e_content.py",
      "--content-root",
      contentRoot,
    ],
    {
      cwd: resolve(desktopRoot, "../.."),
      encoding: "utf8",
      windowsHide: true,
    },
  );
  assert.equal(
    seeded.status,
    0,
    seeded.stderr || "Synthetic fixture setup failed",
  );
  await start();
  assert.match(
    startupLogs,
    /Database connectivity check passed: target=sqlite\+aiosqlite:<file>/,
    "The final frozen sidecar must redact its SQLite database path at startup",
  );
  const runtime = await request("/api/desktop-local/runtime");
  assert.equal(resolve(runtime.content_root), resolve(contentRoot));
  await request("/api/content/source-summary");
  let indexedBook;
  const indexingDeadline = Date.now() + 90_000;
  while (Date.now() < indexingDeadline) {
    const catalog = await request("/api/content/catalog/epub");
    indexedBook = catalog.items.find(
      (item) =>
        item.filename?.includes("mobile-e2e-reading") &&
        item.index_status === "indexed",
    );
    if (indexedBook) break;
    await delay(300);
  }
  assert.ok(
    indexedBook,
    `Frozen EPUB worker did not publish its catalog item\n${startupLogs}\n${logs}`,
  );
  const units = await request(
    `/api/content/units/epub?item_id=${encodeURIComponent(indexedBook.id)}&mode=reading`,
  );
  assert.equal(units.units.length, 1);
  assert.ok(units.units[0].sentence_count >= 5);
  const bundle = await request(
    `/api/content/bundle?source_id=${encodeURIComponent(units.units[0].source_id)}`,
  );
  assert.ok(
    JSON.stringify(bundle).includes(
      "The seeded reader opens a real EPUB chapter.",
    ),
    "Frozen worker output must be readable through the real bundle API",
  );
  const payload = {
    client_mutation_id: "sqlite-gate-write-once",
    mutation_class: "append_only_event",
    domain: "learning",
    entity_type: "gate_event",
    entity_id: "1",
    operation: "observe",
    payload: { marker: "retained across runtime restart" },
  };
  await Promise.all(
    Array.from({ length: 8 }, () =>
      request("/api/desktop-local/mutations", {
        method: "POST",
        body: JSON.stringify(payload),
      }),
    ),
  );
  const first = await request("/api/desktop-local/mutations");
  assert.equal(first.items.length, 1);
  assert.equal(first.items[0].user_id, `local:${profileId}`);
  assert.equal(first.items[0].client_mutation_id, payload.client_mutation_id);
  const denied = await fetch(`${origin}/api/desktop-local/mutations`, {
    headers: { "X-Lumora-Local-Profile-Id": "local_profile_unrelated" },
    signal: AbortSignal.timeout(5_000),
  });
  assert.equal(denied.status, 401);
  await stop();

  // The business owner, not an independent read-only inspector, recovers WAL
  // after forced termination (Windows may need to rebuild/truncate shared memory).
  await start();
  const second = await request("/api/desktop-local/mutations");
  assert.deepEqual(second.items, first.items);

  const database = new DatabaseSync(databasePath, {
    readOnly: true,
    timeout: 5_000,
  });
  try {
    assert.equal(
      database.prepare("PRAGMA journal_mode").get().journal_mode,
      "wal",
    );
    assert.equal(
      database.prepare("PRAGMA quick_check").get().quick_check,
      "ok",
    );
    assert.equal(database.prepare("PRAGMA foreign_key_check").all().length, 0);
    assert.deepEqual(
      database
        .prepare(
          "SELECT revision, name FROM local_schema_migrations ORDER BY revision",
        )
        .all()
        .map((row) => [row.revision, row.name]),
      [
        [1, "baseline-20260907"],
        [2, "legacy-sentence-review-v1"],
        [3, "legacy-reading-review-v1"],
        [4, "audiobook-transcription-jobs-v1"],
        [5, "podcast-transcript-revision-v1"],
        [6, "comic-ocr-job-revision-v1"],
      ],
    );
  } finally {
    database.close();
  }

  await request("/api/desktop-local/backup"); // Portable logical export stays available.
  console.log(
    "Local-Only frozen sidecar: spawned EPUB indexing/bundle, schema, scoped auth, concurrent dedupe, WAL restart and logical export passed.",
  );
} finally {
  await stop();
  assert.ok(
    resolve(directory).startsWith(
      resolve(tmpdir()) + (process.platform === "win32" ? "\\" : "/"),
    ),
  );
  assert.ok(directory.includes("lumora-local-sqlite-gate-"));
  rmSync(directory, { recursive: true, force: true });
}
