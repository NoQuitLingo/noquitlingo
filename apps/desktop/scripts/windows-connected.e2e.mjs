// Run the actual NSIS payload with disposable profiles and no live accounts.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extractFile, listPackage } from "@electron/asar";
import { _electron as electron } from "playwright";

const root = join(import.meta.dirname, "../release/win-unpacked");
const resources = join(root, "resources");
assert(!existsSync(join(resources, "backend")), "Unexpected Python sidecars");
assert(existsSync(join(resources, "web/index.html")));
assert(!existsSync(join(resources, "web/sw.js")));
assert(existsSync(join(resources, "mdict/win32/x64/mdict-host.exe")));

// The native worker and its private node_modules must survive extraResources
// intact outside app.asar. Model weights are downloaded only on request.
const transcriber = "podcast-transcriber/win32-x64";
const worker = join(resources, transcriber);
const files = (dir) => readdirSync(dir, { recursive: true }).sort();
assert.deepEqual(
  files(worker),
  files(join(import.meta.dirname, "../resources", transcriber)),
);
const provider = "node_modules/@transcribe-cpp/win32-x64-cpu-vulkan";
for (const file of [
  "utility.mjs",
  "decode.mjs",
  "inference.mjs",
  "alignment.mjs",
  "whisper.mjs",
  "funasr.mjs",
  "fbank.mjs",
  "qwen-aligner.dll",
  "podcast-whisper.dll",
  "node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime.dll",
  "node_modules/onnxruntime-node/bin/napi-v6/win32/x64/onnxruntime_binding.node",
  "MODEL-NOTICES.txt",
  "node_modules/@koromix/koffi-win32-x64/win32_x64/koffi.node",
  `${provider}/transcribe.dll`,
  `${provider}/ggml-cpu-x64.dll`,
  `${provider}/ggml-vulkan.dll`,
]) {
  assert(existsSync(join(worker, file)), `Missing transcriber file: ${file}`);
}
assert(
  !files(resources).some((file) =>
    /\.(gguf|safetensors|tiktoken)$|large-v3\.model\.bin$/i.test(file),
  ),
);
assert(
  !files(worker).some((file) =>
    /\.(onnx|pyd|py|whl)$|python.*\.dll$/i.test(file),
  ),
);

// Check the Windows filter against the installed updater graph, not a second
// copy of its allowlist. Notice-only directories are not runtime packages.
function checkRuntimePackages() {
  const expected = new Set();
  function visit(name, from) {
    const require = createRequire(from);
    const path = require.resolve(`${name}/package.json`);
    const { version, dependencies } = require(path);
    const id = `${name}@${version}`;
    if (expected.has(id)) return;
    expected.add(id);
    for (const child of Object.keys(dependencies ?? {})) visit(child, path);
  }
  visit("electron-updater", import.meta.url);

  const archive = join(resources, "app.asar");
  const actual = [];
  for (const entry of listPackage(archive)) {
    const path = entry.replaceAll("\\", "/");
    assert(!path.endsWith(".map"), `Unexpected source map: ${path}`);
    assert(!/\.gguf$/i.test(path), `Unexpected bundled model: ${path}`);
    if (!/\/node_modules\/(?:@[^/]+\/)?[^/]+\/package\.json$/.test(path)) {
      continue;
    }
    const { name, version } = JSON.parse(extractFile(archive, entry.slice(1)));
    actual.push(`${name}@${version}`);
  }
  assert.deepEqual(actual.sort(), [...expected].sort());
  for (const notice of [
    "@noquitlingo/shared/src/speech/nano/assets/NOTICE.txt",
    "@noquitlingo/ui-tokens/assets/provider-sign-in/GoogleSans-OFL.txt",
  ]) {
    assert(extractFile(archive, join("node_modules", notice)).length > 0);
  }
}
checkRuntimePackages();

const official = process.argv.includes("--official");
const area = mkdtempSync(join(tmpdir(), "noquitlingo-connected-"));
const env = Object.fromEntries(
  Object.entries(process.env).filter(([key]) =>
    /^(SystemRoot|WINDIR|COMSPEC|PATHEXT|PATH|SYSTEMDRIVE|PROGRAMFILES|PROCESSOR_ARCHITECTURE)$/i.test(
      key,
    ),
  ),
);

async function withClient(
  check,
  profile = mkdtempSync(join(area, "profile-")),
  settings = {},
) {
  writeFileSync(
    join(profile, "desktop-settings.json"),
    JSON.stringify({ uiLocalePreference: "en-US", ...settings }),
  );
  // Verify official updater admission without contacting the release catalog.
  writeFileSync(
    join(profile, "desktop-updates.json"),
    JSON.stringify({ automatic: false }),
  );
  const application = await electron.launch({
    executablePath: join(root, "NoQuitLingo.exe"),
    cwd: profile,
    chromiumSandbox: true,
    args: [
      `--user-data-dir=${profile}`,
      "--disable-gpu",
      "--disable-background-networking",
      "--no-proxy-server",
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
    ],
    env: {
      ...env,
      TEMP: profile,
      TMP: profile,
      APPDATA: profile,
      LOCALAPPDATA: profile,
      USERPROFILE: profile,
      NOQUITLINGO_DESKTOP_APP_DATA_DIR: profile,
      NOQUITLINGO_DESKTOP_USER_DATA_DIR: profile,
      NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
      NOQUITLINGO_DESKTOP_TRAY: "false",
    },
  });
  try {
    const page = await application.firstWindow();
    page.setDefaultTimeout(30_000);
    await check(page, application, profile);
  } finally {
    await application.close();
  }
}

const runtime = (page) =>
  page.evaluate(() => window.noQuitLingoDesktop.getRuntimeInfo());
const cloud = (page) =>
  page.getByRole("button", { name: /Use NoQuitLingo Cloud/ });
async function checkUpdater(page) {
  const state = await page.evaluate(() =>
    window.noQuitLingoDesktop.updates?.getState(),
  );
  assert.equal(Boolean(state), official);
  if (official) assert.equal(state.automatic, false);
}

const requests = [];
const audio = Buffer.from("isolated-download-fixture");
const api = createServer((request, response) => {
  requests.push(request.url);
  response.setHeader("Content-Type", "application/json");
  if (request.url === "/api/auth/registration-status") {
    response.end(JSON.stringify({ registration_allowed: false }));
  } else if (request.url?.startsWith("/api/auth/social/providers")) {
    response.end(JSON.stringify({ providers: [] }));
  } else if (request.url === "/api/podcast/episode/42/download") {
    response
      .writeHead(200, {
        "Content-Type": "audio/mpeg",
        "Content-Length": audio.length,
      })
      .end(audio);
  } else response.writeHead(404).end();
});

async function checkDictionary(page, application) {
  const folder = mkdtempSync(join(area, "dictionary-"));
  execFileSync(
    join(
      import.meta.dirname,
      "../../../packages/native/mdict-reader/target/release/mdict-fixture.exe",
    ),
    [folder],
  );
  await application.evaluate(({ dialog }, path) => {
    dialog.showOpenDialog = async () => ({
      canceled: false,
      filePaths: [path],
    });
  }, folder);
  const request = async (input) => {
    const result = await page.evaluate(
      (command) => window.noQuitLingoDesktop.localDictionaries.request(command),
      input,
    );
    assert.equal(result.status, "ok", result.code);
    return result.data;
  };
  const linked = await request({ operation: "link", requestId: "link" });
  const { installationId } = linked.sources[0];
  await request({ operation: "enabled", installationId, enabled: true });
  const lookup = await request({
    operation: "lookup",
    installationId,
    query: "apple",
    offset: 0,
    requestId: "lookup",
  });
  assert.equal(lookup.status, "found");
}

let appUrl;
let unexpectedRequests = 0;
const other = createServer((_, response) => {
  unexpectedRequests++;
  response.writeHead(503).end();
});
try {
  api.listen(0, "127.0.0.1");
  await once(api, "listening");
  const backend = `http://127.0.0.1:${api.address().port}`;
  await withClient(async (page, application, profile) => {
    await cloud(page).waitFor();
    assert(await cloud(page).isEnabled());
    const info = await runtime(page);
    appUrl = new URL(info.appUrl);
    assert.equal(appUrl.origin, new URL(page.url()).origin);
    assert.equal(appUrl.hostname, "127.0.0.1");
    assert.equal(info.backendMode, "off");
    assert.equal(info.dictionaryMode, "off");
    assert.equal(info.dictionaryIsLocal, false);
    assert.equal(info.localContentBaseUrl, undefined);
    assert.equal(
      await page.evaluate(() => window.noQuitLingoDesktop.connectedOnly),
      true,
    );
    await checkUpdater(page);
    assert.equal(
      (
        await fetch(`${info.appUrl}/api/auth/registration-status`, {
          headers: { accept: "text/html" },
        })
      ).status,
      404,
    );
    await page.getByRole("textbox", { name: "Server address" }).fill(backend);
    await page.getByRole("button", { name: "Connect to my server" }).click();
    await page.waitForURL("**/login**");
    assert(requests.includes("/api/auth/registration-status"));
    assert.equal((await runtime(page)).backendBaseUrl, backend);

    // A pending sign-in must not redirect a download away from the active server.
    const download = await page.evaluate(
      async ({ directoryPath, url }) => {
        const client = window.noQuitLingoDesktop;
        await client.bindBackend("sign-in", "https://example.invalid");
        return client.downloadPodcastEpisodeToPath({
          transferId: "fixture",
          url,
          directoryPath,
          fileName: "episode.mp3",
        });
      },
      {
        directoryPath: join(profile, "downloads"),
        url: `${backend}/api/podcast/episode/42/download`,
      },
    );
    assert.equal(download.ok, true);
    const scope = JSON.stringify([backend, "fixture"]);
    await page.evaluate(async (scope) => {
      const cache = window.noQuitLingoDesktop.clientCache;
      const { generation } = await cache.read(scope, "fixture");
      const now = Date.now();
      await cache.commit(
        {
          scope,
          key: "fixture",
          domain: "navigation",
          schema: 1,
          representation: "fixture",
          payload: "[]",
          bytes: 2,
          validatedAt: now,
          retainUntil: now + 60_000,
        },
        generation,
      );
    }, scope);
    await new Promise((resolve) => api.close(resolve));
    await page.reload();
    await page.waitForFunction(
      async (origin) =>
        (await window.noQuitLingoDesktop.getRuntimeInfo()).backendBaseUrl ===
        origin,
      backend,
    );
    assert.equal((await runtime(page)).desktopRuntimeMode, "self-hosted");
    const cached = await page.evaluate(
      (scope) => window.noQuitLingoDesktop.clientCache.read(scope, "fixture"),
      scope,
    );
    assert.equal(cached.entry?.payload, "[]");
    const file = await page.evaluate(
      (path) => window.noQuitLingoDesktop.readBinaryFile(path),
      download.savedPath,
    );
    assert.equal(file?.dataBase64, audio.toString("base64"));
    await checkDictionary(page, application);
  });

  // This opt-in gate consumes previously verified test weights. Never fetch a
  // multi-gigabyte asset implicitly during ordinary Windows acceptance.
  const models = process.argv.find((arg) =>
    arg.startsWith("--podcast-models="),
  );
  if (models) {
    const { verifyOfflineTranscription } =
      await import("./windows-podcast-transcription.mjs");
    await verifyOfflineTranscription(
      withClient,
      area,
      models.slice("--podcast-models=".length),
    );
  }

  // The previous instance must release its port. Never trust another listener.
  other.listen(Number(appUrl.port), appUrl.hostname);
  await once(other, "listening");
  await withClient(async (page) => {
    await page.locator("#retry").waitFor();
    assert.equal(new URL(page.url()).protocol, "file:");
    assert.equal(unexpectedRequests, 0);
    await new Promise((resolve) => other.close(resolve));
    await page.locator("#retry").click();
    await cloud(page).click();
    await page.waitForURL("**/login**");
    const info = await runtime(page);
    assert.equal(info.desktopRuntimeMode, "cloud");
    assert.equal(info.backendBaseUrl, "https://api.noquitlingo.net");
    await checkUpdater(page);
  });
  console.log(
    "Packaged Windows client: Cloud, custom server, offline download/cache, linked lookup, port conflict and retry passed. Official updater:",
    official,
  );
} finally {
  other.close();
  api.close();
  rmSync(area, { recursive: true, force: true, maxRetries: 5 });
}
