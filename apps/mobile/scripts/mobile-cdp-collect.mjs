import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const DEFAULT_OPTIONS = {
  metro: "http://127.0.0.1:8081",
  appId: "com.noquitlingo.practice",
  targetTitle: null,
  out: null,
  durationMs: 10000,
  reload: false,
  console: true,
  network: true,
  networkBodies: false,
  bodyLimit: 65536,
  performance: true,
  performanceLimit: 200,
  heap: true,
  heapSnapshotOut: null,
  redact: true,
};

const SENSITIVE_HEADER_RE =
  /^(authorization|cookie|set-cookie|x-api-key|x-auth-token)$/i;
const TOKEN_QUERY_RE =
  /([?&](?:access_token|auth|key|refresh_token|token)=)[^&]+/gi;
const BEARER_RE = /Bearer\s+[^\s"']+/gi;

function readOption(argv, index, name) {
  const value = argv[index + 1];
  if (!value || value.startsWith("--")) {
    throw new Error(`${name} requires a value`);
  }
  return value;
}

function readNumberOption(argv, index, name) {
  const raw = readOption(argv, index, name);
  const value = Number(raw);
  if (!Number.isFinite(value) || value < 0) {
    throw new Error(`${name} must be a non-negative number`);
  }
  return value;
}

export function parseArgs(argv) {
  const options = { ...DEFAULT_OPTIONS };

  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index];
    switch (arg) {
      case "--metro":
        options.metro = readOption(argv, index, arg);
        index += 1;
        break;
      case "--app-id":
        options.appId = readOption(argv, index, arg);
        index += 1;
        break;
      case "--target-title":
        options.targetTitle = readOption(argv, index, arg);
        index += 1;
        break;
      case "--out":
        options.out = readOption(argv, index, arg);
        index += 1;
        break;
      case "--duration-ms":
        options.durationMs = readNumberOption(argv, index, arg);
        index += 1;
        break;
      case "--body-limit":
        options.bodyLimit = readNumberOption(argv, index, arg);
        index += 1;
        break;
      case "--performance-limit":
        options.performanceLimit = readNumberOption(argv, index, arg);
        index += 1;
        break;
      case "--heap-snapshot-out":
        options.heapSnapshotOut = readOption(argv, index, arg);
        index += 1;
        break;
      case "--reload":
        options.reload = true;
        break;
      case "--no-reload":
        options.reload = false;
        break;
      case "--console":
        options.console = true;
        break;
      case "--no-console":
        options.console = false;
        break;
      case "--network":
        options.network = true;
        break;
      case "--no-network":
        options.network = false;
        break;
      case "--network-bodies":
        options.networkBodies = true;
        break;
      case "--no-network-bodies":
        options.networkBodies = false;
        break;
      case "--performance":
        options.performance = true;
        break;
      case "--no-performance":
        options.performance = false;
        break;
      case "--heap":
        options.heap = true;
        break;
      case "--no-heap":
        options.heap = false;
        break;
      case "--redact":
        options.redact = true;
        break;
      case "--no-redact":
        options.redact = false;
        break;
      case "--help":
      case "-h":
        options.help = true;
        break;
      default:
        throw new Error(`Unknown option: ${arg}`);
    }
  }

  return options;
}

function redactString(value) {
  return value
    .replace(TOKEN_QUERY_RE, "$1<redacted>")
    .replace(BEARER_RE, "Bearer <redacted>");
}

export function redactSensitive(value, key = "") {
  if (typeof value === "string") {
    return SENSITIVE_HEADER_RE.test(key) ? "<redacted>" : redactString(value);
  }

  if (Array.isArray(value)) {
    return value.map((item) => redactSensitive(item));
  }

  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value).map(([entryKey, entryValue]) => [
        entryKey,
        SENSITIVE_HEADER_RE.test(entryKey)
          ? "<redacted>"
          : redactSensitive(entryValue, entryKey),
      ]),
    );
  }

  return value;
}

export function selectReactNativeTarget(targets, options = {}) {
  if (!Array.isArray(targets) || targets.length === 0) {
    return null;
  }

  const debuggableTargets = targets.filter(
    (target) => target.webSocketDebuggerUrl,
  );
  const { appId, targetTitle } = options;

  if (appId) {
    const byAppId = debuggableTargets.find((target) => target.appId === appId);
    if (byAppId) return byAppId;

    const byTitle = debuggableTargets.find((target) =>
      String(target.title || "").includes(appId),
    );
    if (byTitle) return byTitle;
  }

  if (targetTitle) {
    const titlePattern = new RegExp(targetTitle);
    const byPattern = debuggableTargets.find((target) =>
      titlePattern.test(String(target.title || "")),
    );
    if (byPattern) return byPattern;
  }

  return (
    debuggableTargets.find((target) => target.reactNative) ||
    debuggableTargets.find((target) => target.type === "node") ||
    debuggableTargets[0] ||
    null
  );
}

export function summarizeNetworkEvents(events) {
  const requests = new Map();

  for (const event of events) {
    const params = event.params || {};
    const requestId = params.requestId;
    if (!requestId) continue;

    if (!requests.has(requestId)) {
      requests.set(requestId, {
        requestId,
        method: null,
        url: null,
        status: null,
        mimeType: null,
        encodedDataLength: null,
        errorText: null,
        startTimestamp: null,
        endTimestamp: null,
      });
    }

    const item = requests.get(requestId);

    if (event.method === "Network.requestWillBeSent") {
      item.method = params.request?.method ?? item.method;
      item.url = params.request?.url ?? item.url;
      item.startTimestamp = params.timestamp ?? item.startTimestamp;
    }

    if (event.method === "Network.responseReceived") {
      item.status = params.response?.status ?? item.status;
      item.mimeType = params.response?.mimeType ?? item.mimeType;
    }

    if (event.method === "Network.loadingFinished") {
      item.encodedDataLength =
        params.encodedDataLength ?? item.encodedDataLength;
      item.endTimestamp = params.timestamp ?? item.endTimestamp;
    }

    if (event.method === "Network.loadingFailed") {
      item.errorText = params.errorText ?? item.errorText;
      item.endTimestamp = params.timestamp ?? item.endTimestamp;
    }
  }

  return Array.from(requests.values());
}

class CdpClient {
  constructor(url, onEvent) {
    this.url = url;
    this.onEvent = onEvent;
    this.nextId = 1;
    this.pending = new Map();
    this.socket = null;
  }

  async connect() {
    if (typeof WebSocket !== "function") {
      throw new Error(
        "This script requires a Node.js runtime with global WebSocket support.",
      );
    }

    this.socket = new WebSocket(this.url);
    this.socket.addEventListener("message", (event) =>
      this.handleMessage(event),
    );

    await new Promise((resolve, reject) => {
      this.socket.addEventListener("open", resolve, { once: true });
      this.socket.addEventListener("error", reject, { once: true });
    });
  }

  handleMessage(event) {
    const message = JSON.parse(event.data);
    if (message.id && this.pending.has(message.id)) {
      const pending = this.pending.get(message.id);
      this.pending.delete(message.id);
      if (message.error) {
        pending.reject(
          Object.assign(new Error(message.error.message), {
            cdpError: message.error,
          }),
        );
      } else {
        pending.resolve(message.result ?? {});
      }
      return;
    }

    this.onEvent?.(message);
  }

  send(method, params = {}) {
    const id = this.nextId;
    this.nextId += 1;

    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject, method });
      this.socket.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    if (this.socket?.readyState === WebSocket.OPEN) {
      this.socket.close();
    }
  }
}

async function recordCapability(client, capabilities, method, params = {}) {
  try {
    const result = await client.send(method, params);
    capabilities.push({ method, ok: true });
    return result;
  } catch (error) {
    capabilities.push({
      method,
      ok: false,
      error: error.cdpError || { message: error.message },
    });
    return null;
  }
}

function cdpValue(result) {
  if (result?.result?.type === "undefined") return undefined;
  if (Object.hasOwn(result?.result || {}, "value")) return result.result.value;
  return result?.result?.description ?? result;
}

async function collectPerformance(client, limit) {
  const expression = `(() => {
    const entries = typeof performance?.getEntries === "function" ? performance.getEntries() : [];
    const byType = {};
    for (const entry of entries) {
      const type = entry.entryType || "unknown";
      byType[type] = (byType[type] || 0) + 1;
    }
    return {
      now: typeof performance?.now === "function" ? performance.now() : null,
      count: entries.length,
      byType,
      entries: entries.slice(-${Number(limit)}).map((entry) => ({
        name: entry.name,
        entryType: entry.entryType,
        startTime: Math.round(entry.startTime || 0),
        duration: Math.round(entry.duration || 0),
      })),
    };
  })()`;

  return cdpValue(
    await client.send("Runtime.evaluate", {
      expression,
      returnByValue: true,
      awaitPromise: true,
    }),
  );
}

async function writeHeapSnapshot(client, outputPath) {
  const chunks = [];
  const previousHandler = client.onEvent;
  client.onEvent = (message) => {
    if (message.method === "HeapProfiler.addHeapSnapshotChunk") {
      chunks.push(message.params?.chunk || "");
      return;
    }
    previousHandler?.(message);
  };

  try {
    await client.send("HeapProfiler.takeHeapSnapshot", {
      reportProgress: false,
    });
  } finally {
    client.onEvent = previousHandler;
  }

  fs.mkdirSync(path.dirname(outputPath), { recursive: true });
  fs.writeFileSync(outputPath, chunks.join(""), "utf8");

  return {
    path: outputPath,
    chunks: chunks.length,
    bytes: fs.statSync(outputPath).size,
  };
}

async function fetchTargets(metro) {
  const response = await fetch(new URL("/json/list", metro));
  if (!response.ok) {
    throw new Error(`Failed to fetch Metro targets: HTTP ${response.status}`);
  }
  return response.json();
}

function trimBody(body, limit) {
  if (typeof body !== "string") return body;
  return body.length > limit ? `${body.slice(0, limit)}…<truncated>` : body;
}

export async function collectMobileCdp(options) {
  const startedAt = new Date().toISOString();
  const targets = await fetchTargets(options.metro);
  const target = selectReactNativeTarget(targets, options);
  if (!target) {
    throw new Error("No React Native CDP target found");
  }

  const consoleEvents = [];
  const networkEvents = [];
  const networkBodies = [];
  const errors = [];
  const capabilities = [];
  const bodyPromises = [];

  const client = new CdpClient(target.webSocketDebuggerUrl, (message) => {
    if (
      message.method === "Runtime.consoleAPICalled" ||
      message.method === "Log.entryAdded"
    ) {
      consoleEvents.push(message);
    }

    if (message.method?.startsWith("Network.")) {
      networkEvents.push(message);

      if (
        options.networkBodies &&
        message.method === "Network.loadingFinished"
      ) {
        const requestId = message.params?.requestId;
        bodyPromises.push(
          client
            .send("Network.getResponseBody", { requestId })
            .then((bodyResult) => {
              networkBodies.push({
                requestId,
                ok: true,
                base64Encoded: bodyResult.base64Encoded === true,
                bodyPreview: trimBody(bodyResult.body || "", options.bodyLimit),
              });
            })
            .catch((error) => {
              networkBodies.push({
                requestId,
                ok: false,
                error: error.cdpError || { message: error.message },
              });
            }),
        );
      }
    }
  });

  await client.connect();

  try {
    await recordCapability(client, capabilities, "Runtime.enable");
    await recordCapability(client, capabilities, "Log.enable");

    if (options.network) {
      await recordCapability(client, capabilities, "Network.enable");
    }

    if (options.reload) {
      await recordCapability(client, capabilities, "Page.reload");
    }

    await new Promise((resolve) => setTimeout(resolve, options.durationMs));
    await Promise.allSettled(bodyPromises);

    const performance = options.performance
      ? await collectPerformance(client, options.performanceLimit).catch(
          (error) => {
            errors.push({ source: "performance", message: error.message });
            return null;
          },
        )
      : null;

    const heapUsage = options.heap
      ? await client.send("Runtime.getHeapUsage").catch((error) => {
          errors.push({ source: "heap", message: error.message });
          return null;
        })
      : null;

    const heapSnapshot = options.heapSnapshotOut
      ? await writeHeapSnapshot(client, options.heapSnapshotOut).catch(
          (error) => {
            errors.push({ source: "heap-snapshot", message: error.message });
            return null;
          },
        )
      : null;

    return {
      meta: {
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: options.durationMs,
        metro: options.metro,
        appId: options.appId,
        reload: options.reload,
      },
      target,
      capabilities,
      console: options.console ? consoleEvents : [],
      network: {
        events: options.network ? networkEvents : [],
        summary: options.network ? summarizeNetworkEvents(networkEvents) : [],
        bodies: options.networkBodies ? networkBodies : [],
      },
      performance,
      heap: {
        usage: heapUsage,
        snapshot: heapSnapshot,
      },
      errors,
    };
  } finally {
    client.close();
  }
}

function usage() {
  return `Usage: node ./scripts/mobile-cdp-collect.mjs --out <report.json> [options]

Options:
  --metro <url>              Metro URL, default ${DEFAULT_OPTIONS.metro}
  --app-id <id>              App id, default ${DEFAULT_OPTIONS.appId}
  --target-title <regex>     Fallback target title selector
  --duration-ms <ms>         Capture window, default ${DEFAULT_OPTIONS.durationMs}
  --reload                   Reload JS bundle before capture
  --network-bodies           Attempt Network.getResponseBody on finished requests
  --body-limit <bytes>       Response body preview limit, default ${DEFAULT_OPTIONS.bodyLimit}
  --heap-snapshot-out <path> Write a Hermes heap snapshot artifact
  --no-console               Omit console events from report
  --no-network               Omit network events from report
  --no-performance           Omit performance.getEntries snapshot
  --no-heap                  Omit Runtime.getHeapUsage snapshot
  --no-redact                Disable report redaction
`;
}

async function runCli() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(usage());
    return;
  }

  if (!options.out) {
    throw new Error("--out is required");
  }

  const report = await collectMobileCdp(options);
  const output = options.redact ? redactSensitive(report) : report;

  fs.mkdirSync(path.dirname(path.resolve(options.out)), { recursive: true });
  fs.writeFileSync(options.out, `${JSON.stringify(output, null, 2)}\n`, "utf8");
  console.log(`Wrote ${options.out}`);
}

const isCli = process.argv[1]
  ? path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
  : false;

if (isCli) {
  runCli().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
