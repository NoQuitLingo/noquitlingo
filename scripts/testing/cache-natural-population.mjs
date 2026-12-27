import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Opt-in qualification, never run inside test:ci. Credentials come from the
// caller's environment, never command arguments or reports. No preparation reads.
const platform = process.argv[2];
assert(["android", "desktop"].includes(platform), "Choose android or desktop");
const count = Number(process.env.NOQUITLINGO_CACHE_E2E_RUNS ?? 1);
assert(Number.isInteger(count) && count >= 1 && count <= 50);
const root = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const output = resolve(
  process.env.NOQUITLINGO_CACHE_QUALIFICATION_OUTPUT ??
    resolve(root, `.local/cache-natural-${platform}`),
);
await mkdir(output, { recursive: true });
assert(
  !existsSync(resolve(output, "qualification.json")),
  "Choose a new output directory; never overwrite a failed qualification batch",
);
async function hash(file) {
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(file)) digest.update(chunk);
  return digest.digest("hex");
}
const build =
  platform === "android"
    ? process.env.NOQUITLINGO_CACHE_E2E_RELEASE_APK
    : process.env.NOQUITLINGO_CACHE_E2E_EXECUTABLE;
assert(build, "Qualification requires a release APK or packaged executable");
const artifacts = { executableSha256: await hash(build) };
if (platform === "desktop") {
  artifacts.asarSha256 = await hash(
    resolve(dirname(build), "resources/app.asar"),
  );
  artifacts.webIndexSha256 = await hash(
    resolve(root, "apps/web/dist/index.html"),
  );
}
const schedule = [
  ...Array.from({ length: count }, () => ({
    profile: "normal",
    opportunityMs: 5000,
    ageMs: 0,
  })),
  { profile: "early-exit", opportunityMs: 0, ageMs: 0 },
  { profile: "stale", opportunityMs: 5000, ageMs: 61_100 },
];
const results = [];
const report = {
  protocol: "natural-existing-auth-v3",
  platform,
  artifacts,
  schedule,
  results,
  passed: false,
};
const save = () =>
  writeFile(
    resolve(output, "qualification.json"),
    JSON.stringify(report, null, 2),
  );
await save();
for (const [index, scenario] of schedule.entries()) {
  const directory = resolve(output, String(index + 1).padStart(2, "0"));
  await mkdir(directory, { recursive: true });
  const resultPath = resolve(directory, "report.json");
  const logs = [];
  const started = Date.now();
  const exitCode = await new Promise((done, reject) => {
    const child = spawn(
      process.execPath,
      [
        resolve(
          root,
          platform === "android"
            ? "apps/mobile/scripts/cache-first-paint.e2e.mjs"
            : "apps/desktop/scripts/client-cache-first-paint.e2e.mjs",
        ),
      ],
      {
        cwd: root,
        env: {
          ...process.env,
          NOQUITLINGO_CACHE_E2E_POPULATION: "natural",
          NOQUITLINGO_CACHE_E2E_OUTPUT:
            platform === "android" ? directory : resultPath,
          NOQUITLINGO_CACHE_E2E_OPPORTUNITY_MS: String(scenario.opportunityMs),
          NOQUITLINGO_CACHE_E2E_AGE_MS: String(scenario.ageMs),
        },
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true,
      },
    );
    child.stdout.on("data", (value) => logs.push(value));
    child.stderr.on("data", (value) => logs.push(value));
    child.once("error", reject);
    child.once("exit", done);
  });
  await writeFile(resolve(directory, "run.log"), Buffer.concat(logs));
  const result = await readFile(resultPath, "utf8")
    .then(JSON.parse)
    .catch(() => null);
  const passed = exitCode === 0 && result?.passed === true;
  results.push({
    index: index + 1,
    ...scenario,
    passed,
    elapsedMs: Date.now() - started,
    restored: result?.restored,
  });
  await save();
  console.log(
    `${platform} ${index + 1}/${schedule.length} ${scenario.profile}: ${passed ? "PASS" : "FAIL"}`,
  );
  // In particular, never continue after failed device/account restoration.
  assert(
    passed,
    "Natural population failed; inspect the retained report, do not prepare or rerun this sample into a pass",
  );
}
assert.equal(
  await hash(build),
  artifacts.executableSha256,
  "Artifact changed during qualification",
);
report.passed = true;
await save();
