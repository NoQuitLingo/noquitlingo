import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedChildEnv } from "../src/main/isolatedChildEnv.mjs";

const SIDECAR_LOG_LIMIT = 256 * 1024;

function appendBoundedLog(current, chunk) {
  const combined = current + chunk.toString();
  return combined.length > SIDECAR_LOG_LIMIT
    ? combined.slice(-SIDECAR_LOG_LIMIT)
    : combined;
}

async function getFreeLoopbackPort() {
  const server = net.createServer();
  await new Promise((resolveListen, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolveListen);
  });
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : null;
  await new Promise((resolveClose, reject) => {
    server.close((error) => (error ? reject(error) : resolveClose()));
  });
  assert(port, "Failed to allocate a loopback port");
  return port;
}

function waitForExit(child, timeoutMs) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve(true);
  }
  return new Promise((resolveWait) => {
    const timer = setTimeout(() => {
      child.off("exit", onExit);
      resolveWait(false);
    }, timeoutMs);
    const onExit = () => {
      clearTimeout(timer);
      resolveWait(true);
    };
    child.once("exit", onExit);
  });
}

async function stopProcessTree(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return;
  }
  try {
    process.kill(-child.pid, "SIGTERM");
  } catch {
    child.kill("SIGTERM");
  }
  if (await waitForExit(child, 5_000)) {
    return;
  }
  try {
    process.kill(-child.pid, "SIGKILL");
  } catch {
    child.kill("SIGKILL");
  }
  await waitForExit(child, 5_000);
}

async function probeUntilReady(url, child, timeoutMs, getSpawnError) {
  const deadline = Date.now() + timeoutMs;
  let lastError = "readiness endpoint did not respond";
  while (Date.now() < deadline) {
    const spawnError = getSpawnError();
    if (spawnError) {
      throw spawnError;
    }
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `process exited before readiness (code=${child.exitCode}, signal=${child.signalCode})`,
      );
    }
    try {
      const response = await fetch(url, {
        method: "GET",
        signal: AbortSignal.timeout(2_000),
      });
      const text = await response.text();
      if (response.ok) {
        let body;
        try {
          body = JSON.parse(text);
        } catch {
          throw new Error(
            `readiness endpoint returned non-JSON: ${text.slice(0, 200)}`,
          );
        }
        return body;
      }
      lastError = `HTTP ${response.status}: ${text.slice(0, 200)}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await new Promise((resolveWait) => setTimeout(resolveWait, 250));
  }
  throw new Error(`timed out waiting for ${url}: ${lastError}`);
}

async function runSidecarProbe({
  name,
  binaryPath,
  healthPath,
  timeoutMs,
  env,
  validateBody,
  workingDirectory,
}) {
  let stdout = "";
  let stderr = "";
  let spawnError = null;
  const child = spawn(binaryPath, [], {
    cwd: workingDirectory,
    detached: true,
    env: isolatedChildEnv({
      ...process.env,
      NO_PROXY: "127.0.0.1,localhost",
      no_proxy: "127.0.0.1,localhost",
      ...env,
    }),
    shell: false,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout?.on("data", (chunk) => {
    stdout = appendBoundedLog(stdout, chunk);
  });
  child.stderr?.on("data", (chunk) => {
    stderr = appendBoundedLog(stderr, chunk);
  });
  child.once("error", (error) => {
    spawnError = error;
  });

  try {
    const body = await probeUntilReady(
      healthPath,
      child,
      timeoutMs,
      () => spawnError,
    );
    validateBody(body);
    return body;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    throw new Error(
      `${name} runtime verification failed: ${reason}\n` +
        `--- ${name} stdout ---\n${stdout.trim()}\n` +
        `--- ${name} stderr ---\n${stderr.trim()}`,
    );
  } finally {
    await stopProcessTree(child);
  }
}

export async function verifyPackagedSidecars({
  backendSidecar,
  dictionarySidecar,
}) {
  assert(["linux", "darwin"].includes(process.platform));
  const runtimeRoot = mkdtempSync(
    join(tmpdir(), "noquitlingo-sidecar-verify-"),
  );
  try {
    const contentRoot = join(runtimeRoot, "content");
    const dictionaryArtifacts = join(runtimeRoot, "dictionary-artifacts");
    const dictionaryResources = join(runtimeRoot, "dictionary-resources");
    mkdirSync(contentRoot, { recursive: true });
    mkdirSync(dictionaryArtifacts, { recursive: true });
    mkdirSync(dictionaryResources, { recursive: true });

    const backendPort = await getFreeLoopbackPort();
    const databasePath = join(runtimeRoot, "noquitlingo.sqlite");
    const backendBody = await runSidecarProbe({
      name: "backend sidecar",
      binaryPath: backendSidecar,
      healthPath: `http://127.0.0.1:${backendPort}/readyz`,
      timeoutMs: 120_000,
      workingDirectory: runtimeRoot,
      env: {
        NOQUITLINGO_DESKTOP_BACKEND_HOST: "127.0.0.1",
        NOQUITLINGO_DESKTOP_BACKEND_PORT: String(backendPort),
        DATABASE_URL: `sqlite+aiosqlite:///${databasePath}`,
        NOQUITLINGO_LOCAL_DATABASE_PATH: databasePath,
        NOQUITLINGO_LOCAL_PROFILE_ID: `${process.platform}-package-verification`,
        DESKTOP_LOCAL_SCHEMA_AUTO_CREATE: "true",
        CONTENT_ROOT: contentRoot,
        USER_HOME: runtimeRoot,
        DICTIONARY_QUERY_MODE: "remote",
        DICTIONARY_SERVICE_MANAGED: "false",
        CONTENT_INDEX_STARTUP_PREWARM_ENABLED: "false",
        PODCAST_AUTO_REFRESH_ENABLED: "false",
        SPEECH_SYNTHESIS_PROVIDER: "disabled",
        CONTENT_OCR_PROVIDER: "disabled",
        TRANSCRIPTION_LOCAL_ENGINE: "disabled",
      },
      validateBody(body) {
        assert.equal(body?.status, "ready");
        assert.equal(
          body?.db_connected,
          true,
          "backend /readyz must confirm the isolated SQLite database is connected",
        );
      },
    });

    const dictionaryPort = await getFreeLoopbackPort();
    const dictionaryBody = await runSidecarProbe({
      name: "dictionary sidecar",
      binaryPath: dictionarySidecar,
      healthPath: `http://127.0.0.1:${dictionaryPort}/readyz`,
      timeoutMs: 90_000,
      workingDirectory: runtimeRoot,
      env: {
        NOQUITLINGO_DESKTOP_DICTIONARY_HOST: "127.0.0.1",
        NOQUITLINGO_DESKTOP_DICTIONARY_PORT: String(dictionaryPort),
        DICTIONARY_ARTIFACTS_DIR: dictionaryArtifacts,
        DICTIONARY_BASE_DIR: dictionaryResources,
        DICTIONARY_SERVICE_PROFILE: "default",
        DICTIONARY_WARMUP_WORDS: "",
        DICTIONARY_LOCAL_IMPORT_ENABLED: "false",
      },
      validateBody(body) {
        assert(
          body?.status === "ready" || body?.status === "not_ready",
          "dictionary /readyz must return a structured readiness status",
        );
      },
    });

    return { backend: backendBody, dictionary: dictionaryBody };
  } finally {
    rmSync(runtimeRoot, { recursive: true, force: true });
  }
}
