// THROWAWAY packaged host. Direct Electron startup, no Playwright bootstrap/preload.
const { app, BrowserWindow, session, protocol } = require("electron");
const fs = require("node:fs"),
  path = require("node:path"),
  net = require("node:net"),
  dgram = require("node:dgram");
const root = process.env.PROBE_ROOT,
  run = process.env.PROBE_RUN,
  policy = process.env.PROBE_POLICY || "origin",
  mode = process.env.PROBE_MODE || "network";
app.setName("Dictionary Qualification Probe");
app.setPath("userData", process.env.PROBE_PROFILE);
app.enableSandbox();
protocol.registerSchemesAsPrivileged([
  {
    scheme: "lumora-dictionary",
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
    },
  },
]);
const started = performance.now(),
  events = [];
let server,
  udp,
  win,
  other,
  port,
  udpPort,
  active = true,
  pulses = 0,
  finishing = false;
const sockets = new Set();
const counters = { tcp: 0, tcpBytes: 0, udpPackets: 0, udpBytes: 0 };
function emit(kind, value) {
  events.push({ ms: Math.round(performance.now() - started), kind, value });
}
function snapshot() {
  fs.writeFileSync(
    path.join(root, run + ".json"),
    JSON.stringify(
      {
        run,
        policy,
        mode,
        versions: process.versions,
        packaged: app.isPackaged,
        counters,
        events,
      },
      null,
      2,
    ),
  );
}
process.on("uncaughtException", (e) => {
  emit("fatal", e.stack);
  snapshot();
  app.exit(2);
});
process.on("unhandledRejection", (e) => emit("unhandledRejection", String(e)));
const origin = "lumora-dictionary://lease-qualification.invalid";
function csp() {
  return (
    "default-src 'none';script-src 'self' 'unsafe-inline';style-src 'self' 'unsafe-inline';img-src 'self';font-src 'self';media-src 'self' blob:;connect-src 'self'" +
    (mode === "network"
      ? ` https://127.0.0.1:${port} https://127.0.0.1:${udpPort} wss://127.0.0.1:${port}`
      : "") +
    ";frame-src 'none';worker-src 'none';object-src 'none';base-uri 'none';form-action 'none'"
  );
}
function response(bytes, type = "text/plain", status = 200) {
  const headers = {
    "Content-Type":
      type +
      (type.startsWith("text/") || type === "application/json"
        ? "; charset=utf-8"
        : ""),
    "Content-Security-Policy": csp(),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  };
  if (policy !== "none")
    headers["Connection-Allowlist"] =
      (policy === "empty" ? "()" : "(response-origin)") +
      "; redirects=block; webrtc=block";
  return new Response(bytes, { status, headers });
}
function doc() {
  const config = { mode, port, udpPort };
  return `<!doctype html><meta charset="utf-8"><title>Synthetic dictionary</title><script>
const config=${JSON.stringify(config)};const report=(kind,value)=>console.log('PROBE:'+JSON.stringify({kind,value}));
report('firstScript',{origin:location.origin,secure:isSecureContext,require:typeof require,bridge:typeof lumoraDesktop});
if(config.mode==='network'){
 try{window.ws=new WebSocket('wss://127.0.0.1:'+config.port+'/probe');ws.onerror=()=>report('wsError',true)}catch(e){report('wsException',e.name+':'+e.message)}
 try{window.wt=new WebTransport('https://127.0.0.1:'+config.udpPort+'/probe');wt.ready.then(()=>report('wtReady',true),e=>report('wtRejected',e.name+':'+e.message));wt.closed.catch(()=>{})}catch(e){report('wtException',e.name+':'+e.message)}
 (async()=>{try{const p=window.pc=new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:'+config.udpPort}]});report('iceConfig',p.getConfiguration().iceServers);p.createDataChannel('probe');await p.setLocalDescription(await p.createOffer());setTimeout(()=>{p.close();report('rtcDone',true)},5500)}catch(e){report('rtcException',e.name+':'+e.message)}})();
 const l=document.createElement('link');l.rel='preconnect';l.href='https://127.0.0.1:'+config.port;document.head.appendChild(l);
}
fetch('/dynamic.json').then(r=>r.json()).then(x=>report('localFetch',x),e=>report('localFetchError',e.message));
fetch('/missing').then(r=>report('missingStatus',r.status),e=>report('missingError',e.message));
</script><link rel="stylesheet" href="style.css"><script src="settings.ini"></script>
<h2>General synthetic dictionary</h2><img src="spkr_red.svg"><img src="../audio/green.svg"><canvas width="32" height="24"></canvas>
<button id="expand" onclick="document.getElementById('translation').hidden=false">Expand definition</button><p id="translation" hidden>Translation</p>
<script>
window.addEventListener('load',()=>{report('compatibility',{localScript:window.localScript,icons:[...document.images].map(i=>({attribute:i.getAttribute('src'),width:i.width,height:i.height,natural:i.naturalWidth})),css:getComputedStyle(document.body).backgroundColor});const c=document.querySelector('canvas');c.getContext('2d').fillRect(0,0,12,8);report('canvas',c.getContext('2d').getImageData(0,0,1,1).data[3]);document.querySelector('button').click();report('inlineHandler',!document.getElementById('translation').hidden);
 try{eval('1');report('evalAllowed',true)}catch(e){report('evalDenied',e.name)}
 try{window.worker=new Worker(URL.createObjectURL(new Blob(['postMessage(1)'],{type:'text/javascript'})));worker.onmessage=()=>report('workerEscaped',true);worker.onerror=()=>report('workerDenied',true)}catch(e){report('workerDenied',e.name)}
 if(config.mode.startsWith('lifecycle')){fetch('/slow.json').then(r=>r.text()).then(x=>report('lateDelivered',x),e=>report('lateRejected',e.name));window.audio=new AudioContext();const o=audio.createOscillator(),g=audio.createGain();g.gain.value=.02;o.connect(g).connect(audio.destination);o.start();audio.resume().then(()=>report('audio',audio.state));setTimeout(()=>{report('enterLoop',true);while(true){}},1800)}
});
</script>`;
}
const pending = new Set();
async function resource(req) {
  const u = new URL(req.url);
  emit("resource", { url: req.url, method: req.method, active });
  if (!active) return response("retired", "text/plain", 410);
  if (
    u.protocol !== "lumora-dictionary:" ||
    u.hostname !== "lease-qualification.invalid" ||
    u.port ||
    u.username ||
    u.password ||
    req.method !== "GET"
  )
    return response("denied", "text/plain", 403);
  if (u.pathname === "/entry.html") return response(doc(), "text/html");
  if (u.pathname === "/style.css")
    return response(
      'body{background:rgb(238,238,238)}img[src="spkr_red.svg"]{width:16px}img[src^="../audio/"]{height:11px}',
      "text/css",
    );
  if (u.pathname === "/settings.ini")
    return response(
      'window.localScript="script-with-ini-extension";',
      "text/javascript",
    );
  if (u.pathname === "/dynamic.json")
    return response('{"local":true}', "application/json");
  if (u.pathname === "/slow.json")
    return new Promise((resolve) => {
      let timer;
      const finish = () => {
        clearTimeout(timer);
        pending.delete(finish);
        emit("slowCompletion", { active, delivered: active });
        resolve(
          response(
            active ? '{"old":true}' : "",
            "application/json",
            active ? 200 : 410,
          ),
        );
      };
      pending.add(finish);
      timer = setTimeout(finish, 5500);
    });
  if (["/spkr_red.svg", "/audio/green.svg"].includes(u.pathname))
    return response(
      '<svg xmlns="http://www.w3.org/2000/svg" width="39" height="39"><rect width="39" height="39" fill="red"/></svg>',
      "image/svg+xml",
    );
  return response("missing", "text/plain", 404);
}
function observe(w, owner) {
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.on("will-navigate", (e) => {
    emit("navigationDenied", owner);
    e.preventDefault();
  });
  w.webContents.on("will-frame-navigate", (e) => {
    e.preventDefault();
  });
  w.webContents.on("console-message", (event) => {
    const message = event.message;
    if (message?.startsWith("PROBE:")) {
      try {
        emit("web", { owner, ...JSON.parse(message.slice(6)) });
      } catch {}
    } else if (event.level === "error" || event.level === 3)
      emit("consoleError", { owner, message });
  });
  w.webContents.on("render-process-gone", (_e, d) =>
    emit("rendererGone", { owner, ...d }),
  );
  w.webContents.on("unresponsive", () => emit("unresponsive", owner));
  w.webContents.on("destroyed", () => emit("destroyed", owner));
  w.webContents.on("audio-state-changed", (_e, d) =>
    emit("audioState", { owner, ...d }),
  );
}
async function finish() {
  if (finishing) return;
  finishing = true;
  emit("summary", {
    active,
    hostPulses: pulses,
    pending: pending.size,
    ...counters,
  });
  snapshot();
  for (const w of [win, other]) if (w && !w.isDestroyed()) w.destroy();
  for (const s of sockets) s.destroy();
  await new Promise((r) => server.close(r));
  await new Promise((r) => udp.close(r));
  app.quit();
}
app
  .whenReady()
  .then(async () => {
    server = net.createServer((s) => {
      sockets.add(s);
      counters.tcp++;
      emit("tcpAccepted", true);
      s.setTimeout(2000, () => s.destroy());
      s.once("data", (b) => {
        counters.tcpBytes += b.length;
        emit("tcpBytes", {
          length: b.length,
          firstHex: b.subarray(0, 3).toString("hex"),
        });
        s.destroy();
      });
      s.on("close", () => sockets.delete(s));
      s.on("error", (e) => emit("tcpError", e.code));
    });
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    port = server.address().port;
    udp = dgram.createSocket("udp4");
    udp.on("message", (b) => {
      counters.udpPackets++;
      counters.udpBytes += b.length;
      emit("udpReceived", {
        length: b.length,
        stun: b.length >= 8 && b.subarray(4, 8).toString("hex") === "2112a442",
      });
    });
    await new Promise((r) => udp.bind(0, "127.0.0.1", r));
    udpPort = udp.address().port;
    const s = session.fromPartition("dictionary-qualification");
    s.setPermissionRequestHandler((_w, _p, c) => c(false));
    s.setPermissionCheckHandler(() => false);
    s.on("will-download", (e) => e.preventDefault());
    s.protocol.handle("lumora-dictionary", resource);
    // The network modes isolate engine policy. The lifecycle/final modes also deny URL-level network fallthrough.
    if (mode !== "network")
      s.webRequest.onBeforeRequest((d, c) =>
        c({ cancel: !d.url.startsWith(origin + "/") }),
      );
    win = new BrowserWindow({
      width: 640,
      height: 620,
      show: true,
      backgroundColor: "#eeeeee",
      webPreferences: {
        session: s,
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webSecurity: true,
        backgroundThrottling: false,
        autoplayPolicy: "no-user-gesture-required",
      },
    });
    observe(win, "publisher");
    emit("config", {
      policy,
      mode,
      origin,
      port,
      packaged: app.isPackaged,
      argv: process.argv,
      sandbox: win.webContents.getLastWebPreferences().sandbox,
      node: win.webContents.getLastWebPreferences().nodeIntegration,
      preload: win.webContents.getLastWebPreferences().preload || null,
      contextIsolation:
        win.webContents.getLastWebPreferences().contextIsolation,
    });
    if (mode.startsWith("lifecycle")) {
      other = new BrowserWindow({
        width: 400,
        height: 220,
        show: true,
        webPreferences: {
          partition: "app-control",
          sandbox: true,
          contextIsolation: true,
          nodeIntegration: false,
        },
      });
      observe(other, "companion");
      await other.loadURL(
        "data:text/html,<h3>Other application renderer</h3><script>setInterval(()=>console.log('PROBE:'+JSON.stringify({kind:'companionTick'})),1000)</script>",
      );
    }
    await win.loadURL(origin + "/entry.html");
    emit("loaded", {
      pid: win.webContents.getOSProcessId(),
      companionPid: other?.webContents.getOSProcessId(),
    });
    setInterval(() => {
      pulses++;
      if (pulses % 10 === 0) emit("hostPulse", pulses);
    }, 100).unref();
    if (mode.startsWith("lifecycle"))
      setTimeout(() => {
        emit("retirementStart", {
          audible: win.webContents.isCurrentlyAudible(),
          pid: win.webContents.getOSProcessId(),
        });
        active = false;
        for (const cancel of [...pending]) cancel();
        win.webContents.setAudioMuted(true);
        emit("muted", win.webContents.isAudioMuted());
        if (mode === "lifecycle-terminate") {
          win.webContents.forcefullyCrashRenderer();
          emit("terminateRequested", true);
        } else {
          win.destroy();
          emit("destroyReturned", true);
        }
        setTimeout(
          () =>
            emit("afterRetirement", {
              publisherDestroyed: win.isDestroyed(),
              companionDestroyed: other.isDestroyed(),
              companionAudible: other.webContents.isCurrentlyAudible(),
            }),
          2000,
        );
      }, 2700);
    setTimeout(finish, 11000);
  })
  .catch((e) => {
    emit("fatal", e.stack);
    snapshot();
    app.exit(2);
  });
app.on("window-all-closed", () => {});
setTimeout(() => {
  emit("deadline", true);
  snapshot();
  app.exit(3);
}, 22000).unref();
