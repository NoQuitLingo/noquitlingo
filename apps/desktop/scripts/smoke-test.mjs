import http from "node:http";
import { spawn } from "node:child_process";

const HOST = "127.0.0.1";
const PORT = 4173;
const TARGET_URL = `http://${HOST}:${PORT}`;
const TIMEOUT_MS = 120000;

function startFixtureServer() {
  const server = http.createServer((_, res) => {
    res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" });
    res.end(
      "<!doctype html><title>LumoraLingo Smoke</title><h1>desktop smoke ok</h1>",
    );
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(PORT, HOST, () => resolve(server));
  });
}

function runDesktopPreview() {
  return new Promise((resolve, reject) => {
    const env = {
      ...process.env,
      LUMORALINGO_DESKTOP_WEB_URL: TARGET_URL,
      LUMORALINGO_DESKTOP_BACKEND_MODE: "off",
      LUMORALINGO_DESKTOP_TRAY: "false",
      LUMORALINGO_DESKTOP_SMOKE_TEST_EXIT_AFTER_LOAD_MS: "1200",
    };

    const child = spawn("pnpm --filter @lumoralingo/desktop preview", {
      env,
      shell: true,
      stdio: ["ignore", "pipe", "pipe"],
    });

    let output = "";
    let done = false;

    const finish = (error) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (error) {
        reject(error);
      } else {
        resolve(output);
      }
    };

    const timer = setTimeout(() => {
      child.kill();
      finish(new Error(`Smoke test timed out after ${TIMEOUT_MS}ms`));
    }, TIMEOUT_MS);

    child.stdout.on("data", (chunk) => {
      output += chunk.toString();
    });

    child.stderr.on("data", (chunk) => {
      output += chunk.toString();
    });

    child.on("error", (error) => {
      finish(error);
    });

    child.on("exit", (code) => {
      const loadedExpectedUrl = output.includes(
        `Loading app URL: ${TARGET_URL}`,
      );
      const isKnownWindowsCiTeardownExit =
        process.platform === "win32" &&
        process.env.GITHUB_ACTIONS === "true" &&
        code === 3221226525 &&
        loadedExpectedUrl;

      if (code !== 0 && !isKnownWindowsCiTeardownExit) {
        finish(
          new Error(`Desktop preview exited with code ${code}\n${output}`),
        );
        return;
      }

      if (!loadedExpectedUrl) {
        finish(
          new Error(
            `Desktop smoke did not confirm URL load. Expected log for ${TARGET_URL}\n${output}`,
          ),
        );
        return;
      }

      if (isKnownWindowsCiTeardownExit) {
        output +=
          "\n[smoke] Ignoring known Windows CI Electron teardown exit code 3221226525 after successful URL load.\n";
      }

      finish();
    });
  });
}

const server = await startFixtureServer();

try {
  const output = await runDesktopPreview();
  process.stdout.write("Desktop smoke test passed.\n");
  process.stdout.write(output);
} finally {
  await new Promise((resolve) => server.close(resolve));
}
