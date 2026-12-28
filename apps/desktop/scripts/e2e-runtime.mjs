import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import http from "node:http";
import { dirname, join, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { _electron as electron } from "playwright";
import { getElectronTestSandboxArgs } from "./electron-runtime-lib.mjs";

const HOST = "127.0.0.1";
const PORT = 4175;
const BASE_URL = `http://${HOST}:${PORT}`;

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const desktopRoot = join(__dirname, "..");
const mainEntry = join(desktopRoot, "out", "main", "index.js");

function startFixtureServer() {
  const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <title>NoQuitLingo Desktop E2E</title>
  </head>
  <body>
    <main id="app">desktop-e2e-ready</main>
  </body>
</html>`;

  const server = http.createServer((_req, res) => {
    res.writeHead(200, {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
    });
    res.end(html);
  });

  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(PORT, HOST, () => resolve(server));
  });
}

async function run() {
  const server = await startFixtureServer();
  const userDataDir = mkdtempSync(join(tmpdir(), "noquitlingo-desktop-e2e-"));
  let electronApp;
  let runError;

  try {
    electronApp = await electron.launch({
      args: [
        ...getElectronTestSandboxArgs(),
        "--disable-gpu",
        "--disable-gpu-compositing",
        "--disable-software-rasterizer",
        "--disable-dev-shm-usage",
        `--user-data-dir=${userDataDir}`,
        mainEntry,
      ],
      env: {
        ...process.env,
        NOQUITLINGO_DESKTOP_PROTOCOL_REGISTRATION: "false",
        NOQUITLINGO_DESKTOP_WEB_URL: BASE_URL,
        NOQUITLINGO_DESKTOP_BACKEND_MODE: "off",
        NOQUITLINGO_DESKTOP_AUTO_UPDATE: "false",
        NOQUITLINGO_DESKTOP_TRAY: "true",
        NOQUITLINGO_DESKTOP_ALLOW_MULTI_INSTANCE: "true",
        NOQUITLINGO_DESKTOP_DISABLE_HARDWARE_ACCELERATION: "true",
        NOQUITLINGO_DESKTOP_APP_DATA_DIR: userDataDir,
        NOQUITLINGO_DESKTOP_USER_DATA_DIR: userDataDir,
      },
    });

    const window = await electronApp.firstWindow();
    await window.waitForFunction(
      (baseUrl) =>
        window.location.href === `${baseUrl}/` &&
        document.querySelector("#app")?.textContent === "desktop-e2e-ready",
      BASE_URL,
    );

    const runtimeInfo = await window.evaluate(async () => {
      return window.noQuitLingoDesktop?.getRuntimeInfo
        ? window.noQuitLingoDesktop.getRuntimeInfo()
        : null;
    });

    assert(runtimeInfo, "runtime info should be available from preload bridge");
    assert.equal(runtimeInfo.appUrl, BASE_URL);
    assert.equal(runtimeInfo.backendMode, "off");
    const isolatedAppDataPath = await window.evaluate(async () =>
      window.noQuitLingoDesktop?.getSystemPath?.("appData"),
    );
    assert.equal(
      resolve(isolatedAppDataPath).toLowerCase(),
      resolve(userDataDir).toLowerCase(),
      "desktop E2E app-data should stay inside the temporary profile",
    );

    const saveOk = await window.evaluate(async () => {
      return window.noQuitLingoDesktop?.saveSettingsSnapshot
        ? window.noQuitLingoDesktop.saveSettingsSnapshot({
            e2e: true,
            scope: "desktop-runtime",
            nested: { ok: 1 },
          })
        : false;
    });
    assert.equal(saveOk, true, "settings snapshot should save successfully");

    const committedPatch = await window.evaluate(async () => {
      return window.noQuitLingoDesktop?.patchSettingsSnapshot
        ? window.noQuitLingoDesktop.patchSettingsSnapshot({
            scope: "desktop-runtime-patched",
          })
        : null;
    });
    assert.equal(
      committedPatch?.e2e,
      true,
      "settings patches should preserve previously committed fields",
    );
    assert.equal(committedPatch?.scope, "desktop-runtime-patched");

    const snapshot = await window.evaluate(async () => {
      return window.noQuitLingoDesktop?.getSettingsSnapshot
        ? window.noQuitLingoDesktop.getSettingsSnapshot()
        : null;
    });
    assert(
      snapshot &&
        snapshot.e2e === true &&
        snapshot.scope === "desktop-runtime-patched",
      "settings snapshot should round-trip the committed patch",
    );

    const networkRoundTrip = await window.evaluate(async () => {
      const shell = window.noQuitLingoDesktop;
      const trusted = { trustedDnsCidrs: ["198.18.0.0/16"] };
      const configured = await shell.patchSettingsSnapshot({
        network: trusted,
      });
      const preserved = await shell.patchSettingsSnapshot({ networkE2e: true });
      const invalidPatch = await shell.patchSettingsSnapshot({
        network: { trustedDnsCidrs: ["0.0.0.0/0"] },
      });
      const invalidRejected = invalidPatch === null;
      const afterInvalid = await shell.getSettingsSnapshot();
      const cleared = await shell.patchSettingsSnapshot({
        network: { trustedDnsCidrs: [] },
      });
      return {
        configured: configured.network,
        preserved: preserved.network,
        afterInvalid: afterInvalid.network,
        cleared: cleared.network,
        invalidRejected,
      };
    });
    for (const phase of ["configured", "preserved", "afterInvalid"])
      assert.deepEqual(networkRoundTrip[phase], {
        trustedDnsCidrs: ["198.18.0.0/16"],
      });
    assert.equal(networkRoundTrip.invalidRejected, true);
    assert.deepEqual(networkRoundTrip.cleared, { trustedDnsCidrs: [] });

    const waitForApplyLog = (stage) =>
      electronApp.waitForEvent("console", {
        predicate: (message) =>
          message.text().includes(`desktop:local-data:apply stage=${stage} `),
        timeout: 5000,
      });
    const [conflictLog, invalidLog, localData] = await Promise.all([
      waitForApplyLog("apply"),
      waitForApplyLog("validate"),
      window.evaluate(async (origin) => {
        const storage = window.noQuitLingoDesktop.localData;
        const scope = JSON.stringify([origin, "private-account"]);
        const generation = await storage.admit(scope);
        const conflict = await storage.apply(scope, generation, {
          origin: "remote",
          ifCheckpoint: { id: "private-checkpoint", snapshot: "stale" },
        });
        const invalid = await storage
          .apply(scope, generation, { origin: "private-batch" })
          .catch((error) => error.message);
        const valid = await storage.apply(scope, generation, {
          origin: "remote",
        });
        return { conflict, invalid, status: valid.status };
      }, BASE_URL),
    ]);
    assert.deepEqual(localData.conflict, { status: "conflict" });
    assert.match(localData.invalid, /Local data unavailable/);
    assert.equal(localData.status, "committed");
    assert.match(conflictLog.text(), /code=conflict$/);
    assert.match(invalidLog.text(), /code=invalid-data$/);
    assert.doesNotMatch(
      conflictLog.text() + invalidLog.text(),
      /private-account|private-checkpoint|private-batch/,
    );

    const taskOpsAck = await window.evaluate(async () => {
      if (!window.noQuitLingoDesktop?.clearTasks) {
        return false;
      }

      await window.noQuitLingoDesktop.clearTasks();
      await window.noQuitLingoDesktop.upsertTask({
        id: "podcast:dl-1",
        title: "Episode 1",
        category: "download",
        status: "in_progress",
        detail: "50%",
      });

      const listed = await window.noQuitLingoDesktop.listTasks();
      if (!Array.isArray(listed) || listed.length !== 1) {
        return false;
      }

      await window.noQuitLingoDesktop.removeTask("podcast:dl-1");
      const listedAfterRemove = await window.noQuitLingoDesktop.listTasks();
      return Array.isArray(listedAfterRemove) && listedAfterRemove.length === 0;
    });
    assert.equal(
      taskOpsAck,
      true,
      "task center IPC APIs should upsert/list/remove records",
    );

    const localProfileAck = await window.evaluate(async () => {
      const shell = window.noQuitLingoDesktop;
      if (
        !shell?.profileStoreGetStatus ||
        !shell?.getLocalProfile ||
        !shell?.ensureLocalProfile
      ) {
        return false;
      }

      const initialStatus = await shell.profileStoreGetStatus();
      if (!initialStatus?.available || initialStatus.schemaVersion !== 1) {
        return false;
      }

      const profile = await shell.ensureLocalProfile({
        displayName: "Desktop E2E Local Profile",
        bindingState: "local_only",
      });
      if (!profile?.localProfileId || profile.bindingState !== "local_only") {
        return false;
      }

      const loadedProfile = await shell.getLocalProfile();
      const finalStatus = await shell.profileStoreGetStatus();
      return (
        loadedProfile?.localProfileId === profile.localProfileId &&
        finalStatus?.profileCount === 1 &&
        finalStatus.pendingSyncCount === 0
      );
    });
    assert.equal(
      localProfileAck,
      true,
      "desktop local profile IPC should support profile/status bootstrap",
    );
    const fileOpsAck = await window.evaluate(async () => {
      const shell = window.noQuitLingoDesktop;
      if (
        !shell?.getSystemPath ||
        !shell?.writeTextFile ||
        !shell?.pathExists
      ) {
        return false;
      }

      const tempDir = await shell.getSystemPath("temp");
      if (!tempDir) {
        return false;
      }

      const filePath = `${tempDir.replace(/[\\/]+$/, "")}${tempDir.includes("\\") ? "\\" : "/"}noquitlingo-desktop-e2e.txt`;
      const writeOk = await shell.writeTextFile({
        filePath,
        content: "desktop-fs-ok",
      });
      if (!writeOk) {
        return false;
      }

      const existsAfterWrite = await shell.pathExists(filePath);
      if (!existsAfterWrite) {
        return false;
      }

      if (shell.deletePath) {
        await shell.deletePath(filePath);
      }

      const existsAfterDelete = await shell.pathExists(filePath);
      return existsAfterDelete === false;
    });
    assert.equal(
      fileOpsAck,
      true,
      "desktop file-system IPC should write and delete files",
    );

    const main = await electronApp.browserWindow(window);
    for (const event of ["activate", "second-instance"]) {
      await main.evaluate((win) => win.close());
      assert.equal(await main.evaluate((win) => win.isVisible()), false);
      await electronApp.evaluate(
        ({ app }, name) => app.emit(name, {}, []),
        event,
      );
      assert(await main.evaluate((win) => win.isVisible()), event);
    }

    await main.evaluate((win) => win.close());
    await electronApp.evaluate(async ({ app }, deepLink) => {
      app.emit(
        "open-url",
        {
          preventDefault() {},
        },
        deepLink,
      );
    }, "noquitlingo://player/podcast/123?from=e2e");

    await window.waitForURL(`${BASE_URL}/player/podcast/123?from=e2e`);
    assert(await main.evaluate((win) => win.isVisible()));
    const currentUrl = await window.evaluate(() => window.location.href);
    assert(
      currentUrl.includes("/player/podcast/123?from=e2e"),
      `deep link should navigate window, got: ${currentUrl}`,
    );

    process.stdout.write("Desktop runtime E2E passed.\n");
  } catch (error) {
    runError = error;
    throw error;
  } finally {
    if (runError) {
      const logPath = join(userDataDir, "logs", "desktop-main.log");
      if (existsSync(logPath)) {
        process.stderr.write("--- desktop-main.log ---\n");
        process.stderr.write(readFileSync(logPath, "utf8"));
        process.stderr.write("--- end desktop-main.log ---\n");
      } else {
        process.stderr.write(`Desktop log not found at ${logPath}\n`);
      }
    }
    if (electronApp) {
      await electronApp.close();
    }
    await new Promise((resolve) => server.close(resolve));
    rmSync(userDataDir, { force: true, recursive: true });
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
