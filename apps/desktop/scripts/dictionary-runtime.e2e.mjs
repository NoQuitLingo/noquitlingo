// Real compiled Desktop main/preload/IPC/catalog/WebContentsView integration.
// Synthetic files and an isolated app profile only; no user catalog or account.
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { createRequire } from "node:module";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import http from "node:http";
import net from "node:net";
import dgram from "node:dgram";
import { chromium } from "playwright";
import { DesktopDictionaryCatalog } from "../out/main/localDictionaryCatalog.js";
const require = createRequire(import.meta.url);
const repo = fileURLToPath(new URL("../../../", import.meta.url));
const area = await mkdtemp(join(tmpdir(), "noquitlingo-runtime-integration-"));
const originals = join(area, "originals"),
  profile = join(area, "profile");
const suffix = process.platform === "win32" ? ".exe" : "";
const core = join(repo, "packages/native/mdict-reader/target/release");
let catalog,
  child,
  browser,
  output = "",
  observations = { tcp: 0, udp: 0 };
const sockets = new Set();
const tcp = net.createServer((socket) => {
  observations.tcp++;
  sockets.add(socket);
  socket.on("error", () => {});
  socket.on("data", () => socket.destroy());
  socket.on("close", () => sockets.delete(socket));
  socket.setTimeout(1000, () => socket.destroy());
});
const udp = dgram.createSocket("udp4");
udp.on("message", (bytes) => {
  observations.udp += bytes.length;
});
const server = http.createServer((_request, response) => {
  response.setHeader("Content-Type", "text/html");
  response.end(
    '<!doctype html><meta charset="utf-8"><title>Dictionary integration</title><body style="margin:0;background:#eee"><main id="root"><header style="height:80px;box-sizing:border-box;padding:20px">Trusted popup controls <button id="close">Close</button></header><div id="dictionary" style="margin:0 20px;width:600px;height:480px"></div></main><script>window.pulses=0;setInterval(()=>pulses++,100);window.runtimeEvents=[];window.noQuitLingoDesktop.localDictionaries.runtime.subscribe(e=>runtimeEvents.push(e));document.querySelector("#close").onclick=()=>noQuitLingoDesktop.localDictionaries.runtime.request({operation:"close",viewId:window.viewId});</script>',
  );
});
const listen = (server) =>
  new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const probe = (tcpPort, udpPort) =>
  `try{window.ws=new WebSocket('wss://127.0.0.1:${tcpPort}/')}catch{};try{window.wt=new WebTransport('https://127.0.0.1:${udpPort}/');wt.ready.catch(()=>{});wt.closed.catch(()=>{})}catch{};(async()=>{try{window.pc=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${udpPort}'}]});pc.createDataChannel('probe');await pc.setLocalDescription(await pc.createOffer())}catch{}})();`;
try {
  await Promise.all([
    mkdir(originals),
    mkdir(profile),
    listen(tcp),
    listen(server),
    new Promise((resolve) => udp.bind(0, "127.0.0.1", resolve)),
  ]);
  const tcpPort = tcp.address().port,
    udpPort = udp.address().port;
  const pageText = `<!doctype html><html><head><meta charset="utf-8"><script>${probe(tcpPort, udpPort)}</script><script src="settings.ini"></script><link rel="stylesheet" href="style.css"></head><body><img src="speaker.svg"><img src="audio/green.svg"><canvas width="20" height="20"></canvas><button id="expand" onclick="document.querySelector('#translation').hidden=false">Expand</button><p id="translation" hidden>Translation</p><a id="audio" href="sound://audio/test.wav">Audio</a><a id="entry" href="entry://US">Entry</a><script>fetch('dynamic.json').then(r=>r.json()).then(v=>window.dataResult=v);fetch('missing.json').then(r=>window.missing=r.status);document.querySelector('canvas').getContext('2d').fillRect(0,0,4,4);</script></body></html>`;
  const fixture = join(area, "publisher.html");
  await writeFile(fixture, pageText);
  assert.equal(
    spawnSync(join(core, "mdict-fixture" + suffix), [originals, fixture])
      .status,
    0,
  );
  await mkdir(join(originals, "audio"));
  await Promise.all([
    writeFile(join(originals, "settings.ini"), "window.localScript=true;"),
    writeFile(join(originals, "dynamic.json"), '{"local":true}'),
    writeFile(
      join(originals, "style.css"),
      'img[src="speaker.svg"]{width:16px}img[src^="audio/"]{height:11px}',
    ),
    ...["speaker.svg", "audio/green.svg"].map((name) =>
      writeFile(
        join(originals, name),
        '<svg xmlns="http://www.w3.org/2000/svg" width="39" height="39"><rect width="39" height="39" fill="red"/></svg>',
      ),
    ),
  ]);
  catalog = new DesktopDictionaryCatalog(
    join(profile, "linked-dictionaries"),
    join(core, "mdict-host" + suffix),
    true,
    async () => originals,
  );
  const ok = async (promise) => {
    const result = await promise;
    assert.equal(result.status, "ok", JSON.stringify(result));
    return result.data;
  };
  const linked = await ok(
    catalog.request({ operation: "link", requestId: "link" }),
  );
  const installationId = linked.sources[0].installationId;
  await ok(
    catalog.request({
      operation: "resources-assign",
      installationId,
      grantRevision: "unconfigured",
      assignments: [{ kind: "directory", path: "" }],
      requestId: "resources",
    }),
  );
  await ok(
    catalog.request({ operation: "enabled", installationId, enabled: true }),
  );
  await ok(
    catalog.request({
      operation: "lookup",
      installationId,
      query: "apple",
      offset: 0,
      requestId: "prepare",
    }),
  );
  await catalog.close();
  catalog = undefined;
  const portReservation = net.createServer();
  await listen(portReservation);
  const debugPort = portReservation.address().port;
  await new Promise((resolve) => portReservation.close(resolve));
  const env = {
    ...process.env,
    NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
    NOQUITLINGO_DESKTOP_WEB_URL: `http://127.0.0.1:${server.address().port}`,
    NOQUITLINGO_DESKTOP_BACKEND_MODE: "off",
    NOQUITLINGO_DESKTOP_AUTO_UPDATE: "false",
    NOQUITLINGO_DESKTOP_TRAY: "false",
    NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
    NOQUITLINGO_DESKTOP_CONTEXT_INSPECTOR: "false",
    NOQUITLINGO_DESKTOP_APP_DATA_DIR: profile,
    NOQUITLINGO_DESKTOP_USER_DATA_DIR: profile,
    NOQUITLINGO_LINKED_DICTIONARIES_EXPERIMENTAL: "1",
    NOQUITLINGO_DICTIONARY_RUNTIME_EXPERIMENTAL: "1",
  };
  delete env.ELECTRON_RUN_AS_NODE;
  child = spawn(
    require("electron"),
    [
      join(repo, "apps/desktop/out/main/index.js"),
      `--remote-debugging-port=${debugPort}`,
    ],
    { env, stdio: ["ignore", "pipe", "pipe"] },
  );
  child.stdout.on("data", (bytes) => {
    output += bytes;
  });
  child.stderr.on("data", (bytes) => {
    output += bytes;
  });
  await new Promise((resolve, reject) => {
    const deadline = setTimeout(() => {
      clearInterval(check);
      reject(new Error("Desktop debug startup timed out\n" + output));
    }, 30000);
    const check = setInterval(() => {
      if (output.includes("DevTools listening on")) {
        clearInterval(check);
        clearTimeout(deadline);
        resolve();
      } else if (child.exitCode !== null) {
        clearInterval(check);
        clearTimeout(deadline);
        reject(new Error(output));
      }
    }, 100);
  });
  browser = await chromium.connectOverCDP(`http://127.0.0.1:${debugPort}`);
  const context = browser.contexts()[0];
  const main = context.pages()[0] ?? (await context.waitForEvent("page"));
  await main.waitForFunction(
    () =>
      window.noQuitLingoDesktop?.localDictionaries?.runtime?.available &&
      window.runtimeEvents,
  );
  const source = await main.evaluate(async (installationId) => {
    const result = await noQuitLingoDesktop.localDictionaries.request({
      operation: "lookup",
      installationId,
      query: "apple",
      offset: 0,
      requestId: "lookup-live",
    });
    if (result.status !== "ok") throw new Error(JSON.stringify(result));
    return result.data;
  }, installationId);
  const open = async (viewId) => {
    const target = context.waitForEvent("page", {
      predicate: (page) => page !== main,
    });
    const result = main.evaluate(
      async ({ viewId, source }) => {
        window.viewId = viewId;
        const rect = document
          .querySelector("#dictionary")
          .getBoundingClientRect();
        return noQuitLingoDesktop.localDictionaries.runtime.request({
          operation: "open",
          viewId,
          installationId: source.source.installationId,
          revision: source.revision,
          documentId: source.body.documents[0].documentId,
          bounds: {
            x: rect.x,
            y: rect.y,
            width: rect.width,
            height: rect.height,
          },
          theme: {
            background: "#eeeeee",
            foreground: "#111111",
            link: "#333333",
            border: "#777777",
            fontFamily: "Arial",
            fontSize: 16,
            lineHeight: 1.5,
            colorScheme: "light",
          },
        });
      },
      { viewId, source },
    );
    const publisher = await target;
    const messages = [];
    publisher.on("console", (message) => {
      messages.push(message.text());
      console.log("PUBLISHER", message.text());
    });
    publisher.on("requestfailed", (request) =>
      console.log("REQUEST FAILED", request.url(), request.failure()),
    );
    publisher.on("response", (response) => {
      if (response.status() >= 400)
        console.log("LOCAL ERROR", response.status(), response.url());
    });
    assert.equal(
      (await result).status,
      "ok",
      JSON.stringify({ output, messages }),
    );
    return publisher;
  };
  const publisher = await open("view-one");
  try {
    await publisher.waitForFunction(
      () =>
        window.localScript === true &&
        window.dataResult?.local === true &&
        window.missing === 404,
      {},
      { timeout: 10000 },
    );
  } catch (error) {
    console.log(
      "LOCAL DIAGNOSTICS",
      await publisher.evaluate(() => ({
        script: window.localScript,
        data: window.dataResult,
        missing: window.missing,
        html: document.documentElement.outerHTML.slice(0, 6000),
        resources: performance
          .getEntriesByType("resource")
          .map((r) => ({ name: r.name, status: r.responseStatus })),
      })),
    );
    throw error;
  }
  const compatibility = await publisher.evaluate(() => ({
    script: window.localScript,
    fetch: window.dataResult,
    icons: [...document.images].map((image) => [
      image.getAttribute("src"),
      image.width,
      image.height,
      image.naturalWidth,
    ]),
    canvas: document
      .querySelector("canvas")
      .getContext("2d")
      .getImageData(0, 0, 1, 1).data[3],
    node: typeof require,
    preload: typeof noQuitLingoDesktop,
    mode: document.compatMode,
  }));
  assert.equal(compatibility.icons[0][1], 16);
  assert.equal(compatibility.icons[1][2], 11);
  assert.equal(compatibility.canvas, 255);
  assert.equal(compatibility.node, "undefined");
  assert.equal(compatibility.preload, "undefined");
  assert.equal(compatibility.mode, "CSS1Compat");
  await publisher.locator("#expand").click();
  assert.equal(await publisher.locator("#translation").isVisible(), true);
  await publisher.locator("#entry").click();
  try {
    await main.waitForFunction(
      () =>
        runtimeEvents.some(
          (event) => event.type === "entry" && event.term === "US",
        ),
      {},
      { timeout: 5000 },
    );
  } catch (error) {
    console.log(
      "ENTRY DIAGNOSTICS",
      await main.evaluate(() => runtimeEvents),
      publisher.url(),
    );
    throw error;
  }
  const media = await context.newCDPSession(publisher);
  const mediaEvents = [];
  media.on("Media.playerEventsAdded", (event) =>
    mediaEvents.push(...event.events.map((item) => item.value)),
  );
  await media.send("Media.enable");
  await publisher.locator("#audio").click();
  await new Promise((resolve) => setTimeout(resolve, 6500)); // bounded transport observation window, not readiness inference
  assert.ok(
    mediaEvents.some((event) => event.includes("kPlay")),
    JSON.stringify(mediaEvents),
  );
  assert.deepEqual(observations, { tcp: 0, udp: 0 });
  const confined = { ...observations };
  const next = await open("view-two");
  if (!publisher.isClosed()) await publisher.waitForEvent("close");
  const pulse = await main.evaluate(() => window.pulses);
  void next
    .evaluate(() => {
      while (true) {}
    })
    .catch(() => {});
  await main.locator("#close").click();
  await main.waitForFunction(() =>
    runtimeEvents.some(
      (event) => event.type === "retired" && event.viewId === "view-two",
    ),
  );
  assert.ok((await main.evaluate(() => window.pulses)) >= pulse);
  if (!next.isClosed()) await next.waitForEvent("close");
  const hostile = await open("view-watchdog");
  void hostile
    .evaluate(() => {
      while (true) {}
    })
    .catch(() => {});
  await main.waitForFunction(
    () =>
      runtimeEvents.some(
        (event) => event.type === "failed" && event.viewId === "view-watchdog",
      ),
    {},
    { timeout: 10000 },
  );
  if (!hostile.isClosed()) await hostile.waitForEvent("close");
  assert.ok((await main.evaluate(() => window.pulses)) > pulse);
  // Positive controls in the authorized main application context, not a
  // production bypass option in the dictionary host.
  await main.evaluate(probe(tcpPort, udpPort));
  await new Promise((resolve) => setTimeout(resolve, 6500));
  assert.ok(observations.tcp > 0);
  assert.ok(observations.udp > 0);
  const events = await main.evaluate(() => runtimeEvents);
  assert.ok(!output.includes("startupData.preloadScripts"), output);
  const receipt = {
    status: "passed",
    scope:
      "real compiled Desktop application main/preload/IPC and embedded host; synthetic trusted popup chrome, not final UI/installer qualification",
    electron: require("electron/package.json").version,
    compatibility,
    audioEvents: mediaEvents,
    confined,
    control: observations,
    events,
  };
  console.log(JSON.stringify(receipt, null, 2));
} finally {
  await catalog?.close();
  if (browser) await browser.close().catch(() => {});
  if (child && child.exitCode === null) {
    if (process.platform === "win32")
      spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], {
        stdio: "ignore",
      });
    else child.kill("SIGTERM");
    await new Promise((resolve) => {
      if (child.exitCode !== null) resolve();
      else {
        child.once("exit", resolve);
        setTimeout(resolve, 5000);
      }
    });
  }
  for (const socket of sockets) socket.destroy();
  await Promise.all([
    new Promise((resolve) => tcp.close(resolve)),
    new Promise((resolve) => server.close(resolve)),
    new Promise((resolve) => udp.close(resolve)),
  ]);
  if (process.env.DICTIONARY_RUNTIME_LOG)
    await writeFile(process.env.DICTIONARY_RUNTIME_LOG, output);
  await rm(area, {
    recursive: true,
    force: true,
    maxRetries: 8,
    retryDelay: 250,
  });
}
