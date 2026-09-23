import assert from "node:assert/strict";
import { createServer, request as httpRequest } from "node:http";
import { spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Opt-in real-device journey. Use a test-owned forwarding origin/account profile,
// never clear app data or modify the real backend's content/learning records.
const device = process.env.LL_CACHE_E2E_DEVICE;
const debuggerDevice = process.env.LL_CACHE_E2E_DEBUGGER_DEVICE ?? device;
const natural = process.env.LL_CACHE_E2E_POPULATION === "natural";
const releaseApk = process.env.LL_CACHE_E2E_RELEASE_APK;
const restoreApk = process.env.LL_CACHE_E2E_RESTORE_APK;
assert(
  !releaseApk || (natural && restoreApk),
  "Release qualification requires natural mode and the original dev-client APK for restoration",
);
let releaseInstalled = false;
const ageMs = Number(process.env.LL_CACHE_E2E_AGE_MS ?? 61_100);
assert(Number.isInteger(ageMs) && ageMs >= 0 && ageMs <= 120_000);
const opportunityMs = Number(process.env.LL_CACHE_E2E_OPPORTUNITY_MS ?? 5000);
assert(
  Number.isInteger(opportunityMs) &&
    opportunityMs >= 0 &&
    opportunityMs <= 30_000,
  "Foreground opportunity must be predeclared between 0 and 30000 ms",
);
const email = process.env.LL_CACHE_E2E_EMAIL;
const password = process.env.LL_CACHE_E2E_PASSWORD;
const backend = new URL(
  process.env.LL_CACHE_E2E_BACKEND ?? "http://127.0.0.1:8000",
);
assert(device && email && password, "Set LL_CACHE_E2E_DEVICE/EMAIL/PASSWORD");
assert(
  ["127.0.0.1", "localhost"].includes(backend.hostname) &&
    backend.protocol === "http:",
  "Use a real local test backend only",
);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../../..");
const output = resolve(
  process.env.LL_CACHE_E2E_OUTPUT ??
    resolve(root, ".local/cache-first-paint/native"),
);
await mkdir(output, { recursive: true });
function command(file, args, input) {
  return new Promise((done, reject) => {
    const child = spawn(file, args, {
      shell: process.platform === "win32" && file === "argent",
      windowsHide: true,
      stdio: ["pipe", "pipe", "pipe"],
    });
    let stdout = "",
      stderr = "";
    child.stdout.on("data", (value) => {
      stdout += value;
    });
    child.stderr.on("data", (value) => {
      stderr += value;
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`${file} timed out`));
    }, 90_000);
    child.once("error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      code === 0
        ? done(stdout)
        : reject(
            new Error(`${file} failed (${code}): ${stderr.slice(0, 300)}`),
          );
    });
    child.stdin.end(input);
  });
}
const argent = async (tool, args) =>
  JSON.parse(
    await command("argent", ["run", tool, "--args", "-"], JSON.stringify(args)),
  );
const adb = (...args) => command("adb", ["-s", device, ...args]);
const delay = (ms) => new Promise((done) => setTimeout(done, ms));
const evaluate = async (expression) =>
  (await argent("debugger-evaluate", { device_id: debuggerDevice, expression }))
    .result;
const moduleExpression = (suffix) =>
  `__r(Array.from(__r.getModules()).find(([,m])=>(m.verboseName||"").endsWith(${JSON.stringify(suffix)}))[0])`;
const platform = moduleExpression("src/lib/platform-init.ts");
const auth = moduleExpression("packages/store/src/modules/auth/store.ts");
const cache = `${moduleExpression("src/lib/mobileClientCache.ts")}.getMobileClientCache()`;
async function job(body) {
  await evaluate(
    `globalThis.__cacheE2EJob={state:"pending"}; (async()=>{${body}})().then(value=>{globalThis.__cacheE2EJob={state:"done",value}}).catch(()=>{globalThis.__cacheE2EJob={state:"failed"}}); "scheduled"`,
  );
  for (let i = 0; i < 45; i++) {
    const result = await evaluate("globalThis.__cacheE2EJob");
    if (result?.state === "done") return result.value;
    if (result?.state === "failed")
      throw new Error(
        "Native owner operation failed (details intentionally not logged)",
      );
    await delay(300);
  }
  throw new Error("Native owner operation timed out");
}
const describe = async () =>
  (await argent("describe", { udid: device })).description;
async function waitFor(pattern) {
  for (let i = 0; i < 15; i++) {
    const tree = await describe();
    if (pattern.test(tree)) return tree;
    if (
      /keeps stopping|Something went wrong|Unable to resolve module/.test(tree)
    )
      throw new Error("Native app blocker");
    await delay(400);
  }
  throw new Error(`Native UI did not reach ${pattern}`);
}
async function waitForReadingSummary() {
  // A static collection header exists while the projection is still loading.
  // Require its populated count AND an actual preview, not just the header.
  return waitFor(
    /id="mobile-home-collection-header-reading"[\s\S]*?StaticText "[1-9][0-9,]* ITEMS"[\s\S]*?id="mobile-home-collection-rail-reading"[\s\S]*?Button "Open /,
  );
}
async function tap(pattern, tree) {
  tree ??= await describe();
  const line = tree
    .split("\n")
    .find((line) => pattern.test(line) && line.includes("[clickable]"));
  assert(line, `No actionable native control for ${pattern}`);
  const bounds = line.match(/\((-?[\d.]+), (-?[\d.]+), ([\d.]+), ([\d.]+)\)$/);
  assert(bounds, "Native control bounds missing");
  const [x, y, width, height] = bounds.slice(1).map(Number);
  assert(
    width > 0 &&
      height > 0 &&
      x >= 0 &&
      y >= 0 &&
      x + width <= 1.001 &&
      y + height <= 1.001,
    "Refuse off-screen gesture",
  );
  await argent("gesture-tap", {
    udid: device,
    x: x + width / 2,
    y: y + height / 2,
  });
}
async function durableRows(includeBooks) {
  return job(`
    const m=${moduleExpression("src/lib/mobileClientCache.ts")};
    const n=${moduleExpression("clientCache/resources/navigation.ts")};
    const b=${moduleExpression("clientCache/resources/sourceLibrary.ts")};
    const identity=${moduleExpression("clientCache/identity.ts")};
    const request=${moduleExpression("packages/api/src/auth.ts")}.authFetch;
    const storage=await m.openMobileCacheStorage();
    const resources=[n.navigationContinueResource(request,{locale:"en-US"}),n.navigationSummaryResource(request,{locale:"en-US",previewLimit:12})];
    if(${Boolean(includeBooks)})resources.push(b.sourceLibraryPageResource(request,{sourceId:"builtin:reading:local",pageSize:36,offset:0,index:0,locale:"en-US"}));
    const flags=[];
    for(const resource of resources){const row=await storage.read(${cache}.getScope(),identity.createCacheKey(resource),Date.now());flags.push(Boolean(row.entry));}
    return flags;
  `);
}
async function requireDurableRows(includeBooks) {
  let persisted;
  for (let attempt = 0; attempt < 12; attempt++) {
    persisted = await durableRows(includeBooks);
    if (persisted.every(Boolean)) return persisted;
    await delay(500);
  }
  throw new Error(
    `Native durable entities absent: ${JSON.stringify(persisted)}`,
  );
}
async function restartApp() {
  await adb("shell", "am", "force-stop", "com.lumoralingo.practice");
  if (releaseInstalled) {
    await adb(
      "shell",
      "am",
      "start",
      "-a",
      "android.intent.action.VIEW",
      "-d",
      "lumoralingo://nav",
      "com.lumoralingo.practice",
    );
  } else {
    // Launch the native dev-client shell before handing it the Metro URL. A
    // cold deep-link launch can race Expo's activity/context creation, including
    // when restoring the dev APK after a successful release journey.
    await adb(
      "shell",
      "am",
      "start",
      "-n",
      "com.lumoralingo.practice/.MainActivity",
    );
    const shell = await waitFor(/mobile-tab-home|Development Build/);
    if (!shell.includes("mobile-tab-home"))
      await argent("open-url", {
        udid: device,
        url: "exp+lumoralingo-mobile://expo-development-client/?url=http%3A%2F%2F127.0.0.1%3A8081",
      });
  }
  // Semantic native readiness before attaching any JavaScript debugger.
  await waitFor(/mobile-tab-home/);
  if (!releaseInstalled) {
    await argent("debugger-connect", { device_id: debuggerDevice });
    await argent("open-url", { udid: device, url: "lumoralingo://nav" });
  }
}
const held = new Set();
const waiters = new Map();
const counts = {};
let pendingJson = 0,
  lastJsonSettlement = Date.now();
async function waitForJsonIdle() {
  const deadline = Date.now() + 45_000;
  while (pendingJson || Date.now() - lastJsonSettlement < 3000) {
    assert(Date.now() < deadline, "Native JSON requests did not settle");
    await delay(200);
  }
}
const release = (kind) => {
  held.delete(kind);
  for (const done of waiters.get(kind) ?? []) done();
  waiters.delete(kind);
};
const server = createServer(async (req, res) => {
  const url = new URL(req.url, backend);
  const kind =
    url.pathname === "/api/content/local-source-library"
      ? Number(url.searchParams.get("items_limit")) > 0
        ? "pages"
        : "directory"
      : url.pathname === "/api/content/asset"
        ? "covers"
        : ["/api/content/continue", "/api/content/source-summary"].includes(
              url.pathname,
            )
          ? "home"
          : "other";
  counts[kind] = (counts[kind] ?? 0) + 1;
  if (["home", "pages", "directory"].includes(kind)) {
    pendingJson++;
    let settled = false;
    const finish = () => {
      if (!settled) {
        settled = true;
        pendingJson--;
        lastJsonSettlement = Date.now();
      }
    };
    res.once("finish", finish);
    res.once("close", finish);
  }
  if (held.has(kind))
    await new Promise((done) => {
      const list = waiters.get(kind) ?? [];
      list.push(done);
      waiters.set(kind, list);
    });
  if (res.destroyed) return;
  const upstream = httpRequest(
    url,
    { method: req.method, headers: { ...req.headers, host: backend.host } },
    (response) => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    },
  );
  upstream.on("error", () => {
    if (!res.headersSent) res.writeHead(502);
    res.end();
  });
  res.on("close", () => upstream.destroy());
  req.pipe(upstream);
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const port = server.address().port;
const proxyOrigin = `http://127.0.0.1:${port}`;
const observations = [];
let restore,
  temporaryAccountId,
  failure,
  restored = false;
let restorationStage = "not-started";
try {
  await adb("reverse", `tcp:${port}`, `tcp:${port}`);
  // A live Metro target alone does not mean the VM is ready after reconnect.
  // Start a fresh dev runtime and require its native Home before provisioning.
  await restartApp();
  restore = await job(
    `const r=await ${platform}.readMobileAccountRegistry(); return {activeAccountId:r.activeAccountId,accountIds:r.accounts.map(a=>a.id)};`,
  );
  assert(
    restore.activeAccountId
      ? restore.accountIds.includes(restore.activeAccountId)
      : restore.accountIds.length === 0,
    "Original account restoration state is required",
  );
  // Persist a valid non-token restoration record BEFORE changing the active account.
  await writeFile(
    resolve(output, "account-restore.json"),
    JSON.stringify(restore),
  );
  if (natural)
    await evaluate(
      `${moduleExpression("src/lib/mobileClientCache.ts")}.getMobileClientCacheDiagnostics().enablePersistenceTrace(); true`,
    );
  temporaryAccountId = await job(
    `const attempt=await ${platform}.beginMobileLoginAccountAttempt({email:${JSON.stringify(email)},backendBaseUrl:${JSON.stringify(proxyOrigin)}}); try { await ${auth}.useAuthStore.getState().login(${JSON.stringify(email)},${JSON.stringify(password)}); } catch(error) { await ${platform}.rollbackMobileLoginAccountAttempt(attempt); throw error; } const r=await ${platform}.readMobileAccountRegistry(); return r.activeAccountId;`,
  );
  assert(
    !restore.accountIds.includes(temporaryAccountId),
    "Journey must own a new scoped profile",
  );
  await writeFile(
    resolve(output, "account-restore.json"),
    JSON.stringify({ ...restore, temporaryAccountId }),
  );
  console.log(
    "Native fixture profile admitted; original account saved for restoration.",
  );
  // Natural population starts at admission of this empty, test-owned scope.
  // Do not restart after account setup: that could silently prepare retained data.
  if (releaseApk) {
    // Provision only verified auth; retire owners and clear this disposable scope.
    assert(
      await job(
        `const owner=${cache}; const scope=owner.getScope(); owner.setScope(null); return await owner.invalidateScope(scope);`,
      ),
      "Test-scoped disposable clear failed",
    );
    await adb("shell", "am", "force-stop", "com.lumoralingo.practice");
    await adb("install", "-r", releaseApk);
    releaseInstalled = true;
    assert(
      !/\bDEBUGGABLE\b/.test(
        await adb("shell", "dumpsys", "package", "com.lumoralingo.practice"),
      ),
      "Qualification APK must not be debuggable",
    );
    await restartApp();
  } else if (natural)
    await argent("open-url", { udid: device, url: "lumoralingo://nav" });
  else await restartApp();
  await waitFor(/ViewGroup "(?:AUDIOBOOK|PODCAST|READING), .+\[clickable\]/);
  await waitForReadingSummary();
  observations.push({
    scenario: "real-local-account-native-home",
    summaryCountAndPreview: true,
  });
  console.log(
    "Native Home ready; opening Books with directory and covers held.",
  );
  if (!natural) {
    held.add("directory");
    held.add("covers");
  }
  await tap(/id="mobile-home-collection-header-reading"/);
  // Account admission can relayout the Home rail during the first gesture.
  // Retry only while the exact Home control is still visible, never a blind tap.
  await delay(500);
  if (!counts.pages) {
    const current = await describe();
    if (current.includes('id="mobile-home-collection-header-reading"'))
      await tap(/id="mobile-home-collection-header-reading"/, current);
  }
  const shelf = await waitFor(/"Open .+ details"/);
  assert(
    counts.pages > 0 && counts.directory > 0,
    "Explicit page and directory must start independently",
  );
  await tap(/"Open .+ details"/, shelf);
  await waitFor(/Study Modes/);
  observations.push({
    scenario: natural
      ? "natural-native-books-metadata-and-details"
      : "native-books-metadata-and-details-with-directory-and-cover-held",
    delayedCoverRequests: counts.covers ?? 0,
  });
  release("directory");
  release("covers");
  if (natural) {
    // Fixed window from usable detail metadata, never extended by storage state.
    // Snapshot counters only: no owner/storage reads, polling or repair preparation.
    const windowStarted = Date.now();
    await delay(opportunityMs);
    const diagnostics = releaseInstalled
      ? null
      : await evaluate(
          `${moduleExpression("src/lib/mobileClientCache.ts")}.getMobileClientCacheDiagnostics().persistenceSnapshot()`,
        );
    await adb("shell", "am", "force-stop", "com.lumoralingo.practice");
    observations.push({
      scenario: "natural-population-cutoff",
      opportunityMs,
      observedWindowMs: Date.now() - windowStarted,
      diagnostics,
    });
  } else {
    await argent("open-url", { udid: device, url: "lumoralingo://nav" });
    await waitFor(/Pick up where you left off\./);
    await waitForJsonIdle();
    observations.push({
      scenario: "optional-cold-publication",
      persisted: await durableRows(true),
    });
    // Retained-cache restoration has an explicit fixture precondition. Populate
    // through the real cache owner + real authenticated backend (not direct SQL,
    // injected rows or mocked responses). Optional cold writes can legitimately
    // miss their 2s budget in a busy development client; that is recorded above.
    if (!(await evaluate(`${cache}.canRestoreScope(${cache}.getScope())`))) {
      observations.push({
        scenario: "retained-fixture-waits-for-existing-storage-repair-cooldown",
      });
      await delay(31_100);
      await job(`
      const n=${moduleExpression("clientCache/resources/navigation.ts")};
      const request=${moduleExpression("packages/api/src/auth.ts")}.authFetch;
      await ${cache}.read(n.navigationContinueResource(request,{locale:"en-US"}),{force:true});return true;
    `);
      await waitForJsonIdle();
    }
    const preparation = await job(`
    const n=${moduleExpression("clientCache/resources/navigation.ts")};
    const b=${moduleExpression("clientCache/resources/sourceLibrary.ts")};
    const request=${moduleExpression("packages/api/src/auth.ts")}.authFetch;
    const owner=${cache}; const results=[];
    for(const resource of [n.navigationContinueResource(request,{locale:"en-US"}),n.navigationSummaryResource(request,{locale:"en-US",previewLimit:12}),b.sourceLibraryPageResource(request,{sourceId:"builtin:reading:local",pageSize:36,offset:0,index:0,locale:"en-US"})]) {
      const before=owner.canRestoreScope(owner.getScope());
      const result=await owner.read(resource,{force:true});
      results.push({before,after:owner.canRestoreScope(owner.getScope()),source:result.source});
    }
    return results;
  `);
    observations.push({
      scenario: "retained-cache-fixture-preparation",
      preparation,
    });
    const persisted = await requireDurableRows(true);
    observations.push({
      scenario: "real-expo-sqlite-retained-fixture-publication",
      persisted,
    });
    console.log(
      "Native Books/actions passed; durable SQLite rows confirmed. Aging before process restart.",
    );
  }
  await delay(ageMs);
  held.add("home");
  held.add("directory");
  held.add("pages");
  held.add("covers");
  await restartApp();
  await waitFor(/ViewGroup "(?:AUDIOBOOK|PODCAST|READING), .+\[clickable\]/);
  await waitForReadingSummary();
  observations.push({
    scenario: "native-process-restart-home-from-sqlite-before-validation",
    summaryCountAndPreview: true,
  });
  console.log("Native process-restart Home restored before validation.");
  await tap(/id="mobile-home-collection-header-reading"/);
  await waitFor(/"Open .+ details"/);
  await tap(/"Open .+ details"/);
  await waitFor(/Study Modes/);
  observations.push({
    scenario:
      "native-process-restart-books-from-sqlite-before-json-and-artwork",
  });
  for (const kind of [...held]) release(kind);
  await delay(3000);
  await adb("shell", "input", "keyevent", "KEYCODE_HOME");
  await argent("launch-app", {
    udid: device,
    bundleId: "com.lumoralingo.practice",
  });
  await waitFor(/Study Modes/);
  observations.push({
    scenario: "native-background-resume-retains-actionable-details",
  });
} catch (error) {
  failure = error;
  observations.push({
    scenario: "diagnostic",
    persistence: releaseInstalled
      ? null
      : await evaluate(
          `${moduleExpression("src/lib/mobileClientCache.ts")}.getMobileClientCacheDiagnostics().persistenceSnapshot()`,
        ).catch(() => null),
    diagnostics: releaseInstalled
      ? null
      : await evaluate(
          `${moduleExpression("src/lib/mobileClientCache.ts")}.getMobileClientCacheDiagnostics().snapshot()`,
        ).catch(() => null),
  });
} finally {
  for (const kind of [...held]) release(kind);
  if (restore) {
    try {
      if (releaseInstalled) {
        restorationStage = "install-original-apk";
        await adb("shell", "am", "force-stop", "com.lumoralingo.practice");
        await adb("install", "-r", restoreApk);
        releaseInstalled = false;
        restorationStage = "start-original-dev-client";
        try {
          await restartApp();
        } catch {
          // Recovery only: never repeat the measured release/cache journey.
          // Expo's dev launcher can fail native context creation after APK swaps.
          observations.push({
            scenario: "original-dev-client-relaunch-recovery",
          });
          await restartApp();
        }
      }
      await evaluate(
        `${moduleExpression("src/lib/mobileClientCache.ts")}.getMobileClientCacheDiagnostics().enablePersistenceTrace(false); true`,
      ).catch(() => {});
      await argent("debugger-connect", { device_id: debuggerDevice });
      restorationStage = "activate-original-account";
      if (restore.activeAccountId)
        await job(
          `await ${platform}.activateMobileAccountById(${JSON.stringify(restore.activeAccountId)}); await ${auth}.useAuthStore.getState().refreshUser(); return true;`,
        );
      restorationStage = "remove-test-account";
      if (
        temporaryAccountId &&
        !restore.accountIds.includes(temporaryAccountId)
      )
        await job(
          `await ${platform}.removeMobileAccountById(${JSON.stringify(temporaryAccountId)}); return true;`,
        );
      restorationStage = "verify-account-set";
      restored = await job(
        `const r=await ${platform}.readMobileAccountRegistry(); return r.activeAccountId===${JSON.stringify(restore.activeAccountId)} && JSON.stringify(r.accounts.map(a=>a.id).sort())===${JSON.stringify(JSON.stringify([...restore.accountIds].sort()))};`,
      );
      await argent("open-url", { udid: device, url: "lumoralingo://nav" });
      await evaluate(
        "delete globalThis.__cacheE2EJob; delete globalThis.__cacheE2ERestore; true",
      );
    } catch {
      restored = false;
    }
  }
  await adb("reverse", "--remove", `tcp:${port}`).catch(() => {});
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
  await writeFile(
    resolve(output, "report.json"),
    JSON.stringify(
      {
        runtime: releaseApk
          ? "Non-debuggable Android release APK + real local backend + Expo SQLite (no JS debugger during journey)"
          : "Android dev-client + current Metro code + real local backend + Expo SQLite",
        population: natural
          ? "natural-no-preparation"
          : "prepared-retained-fixture",
        opportunityMs: natural ? opportunityMs : undefined,
        ageMs,
        passed: !failure && (!restore || restored),
        restored: !restore || restored,
        restorationFailureStage: restore && !restored ? restorationStage : null,
        observations,
        requestCounts: counts,
        failure: failure ? String(failure) : null,
      },
      null,
      2,
    ),
  );
}
assert(
  !restore || restored,
  "Original account restoration failed: use account-restore.json immediately",
);
if (failure) throw failure;
console.log(`Native cache first-paint E2E passed: ${output}`);
