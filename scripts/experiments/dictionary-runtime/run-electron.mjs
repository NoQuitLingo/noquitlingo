// THROWAWAY direct packaged-host launcher. No Playwright and no activation flags.
import fs from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { createHash } from "node:crypto";
const root = path.dirname(fileURLToPath(import.meta.url));
const policy = process.argv[2] || "origin",
  mode = process.argv[3] || "network";
const run =
  `electron-${policy}-${mode}-packaged` +
  (process.argv[4] ? "-" + process.argv[4] : "");
const engine = path.join(root, "electron-44.7.0"),
  appdir = path.join(engine, "resources/app");
await fs.mkdir(appdir, { recursive: true });
await fs.writeFile(
  path.join(appdir, "package.json"),
  JSON.stringify({
    name: "dictionary-qualification-probe",
    version: "0.0.0",
    main: "main.cjs",
  }),
);
await fs.writeFile(
  path.join(appdir, "main.cjs"),
  "require('../../../electron-probe.cjs');\n",
);
try {
  await fs.access(path.join(root, run + ".json"));
  throw new Error("Refuse overwriting previous receipt");
} catch (e) {
  if (e.code !== "ENOENT") throw e;
}
const profile = await fs.mkdtemp(
  path.join(os.tmpdir(), "dictionary-qualification-"),
);
const env = {
  ...process.env,
  PROBE_ROOT: root,
  PROBE_RUN: run,
  PROBE_POLICY: policy,
  PROBE_MODE: mode,
  PROBE_PROFILE: profile,
};
delete env.ELECTRON_RUN_AS_NODE;
const log = await fs.open(path.join(root, run + ".log"), "wx");
const executable = path.join(engine, "DictionaryQualificationProbe.exe");
await fs.copyFile(path.join(engine, "electron.exe"), executable);
let receipt = {
  run,
  profile,
  executable,
  scriptSha256: createHash("sha256")
    .update(await fs.readFile(path.join(root, "electron-probe.cjs")))
    .digest("hex"),
};
try {
  const child = spawn(executable, [], {
    env,
    stdio: ["ignore", log.fd, log.fd],
  });
  receipt.pid = child.pid;
  await fs.writeFile(
    path.join(root, run + "-ownership.json"),
    JSON.stringify(receipt, null, 2),
  );
  const timer = setTimeout(() => {
    receipt.killedByDeadline = true;
    child.kill();
  }, 35000);
  receipt.exit = await new Promise((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(timer);
  await log.close();
  await fs.rm(profile, {
    recursive: true,
    force: true,
    maxRetries: 10,
    retryDelay: 200,
  });
  receipt.profileRemoved = true;
  await fs.writeFile(
    path.join(root, run + "-ownership.json"),
    JSON.stringify(receipt, null, 2),
  );
  const r = JSON.parse(
    await fs.readFile(path.join(root, run + ".json"), "utf8"),
  );
  console.log(
    JSON.stringify(
      {
        run,
        exit: receipt.exit,
        versions: { electron: r.versions.electron, chrome: r.versions.chrome },
        packaged: r.packaged,
        counters: r.counters,
        observations: r.events.filter((e) =>
          [
            "web",
            "consoleError",
            "fatal",
            "summary",
            "config",
            "loaded",
            "retirementStart",
            "slowCompletion",
            "rendererGone",
            "destroyed",
            "destroyReturned",
            "terminateRequested",
            "muted",
            "afterRetirement",
            "audioState",
          ].includes(e.kind),
        ),
      },
      null,
      2,
    ),
  );
  if (receipt.exit.code !== 0) process.exitCode = 1;
} catch (e) {
  console.error(e);
  console.error("Ownership receipt:", receipt);
  process.exitCode = 1;
}
