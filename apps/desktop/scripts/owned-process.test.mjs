import assert from "node:assert/strict";
import { EventEmitter, once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  spawnOwnedSidecar,
  stopOwnedProcess,
  waitForOwnedProcessCleanup,
} from "../out/main/ownedProcess.js";

// macOS commonly exposes /var as an alias of /private/var. Match the
// canonical temporary root used by the real process owner.
const fixture = mkdtempSync(
  join(realpathSync(tmpdir()), "lumora-owned-process-test-"),
);
const retained = join(fixture, "retained-business.sqlite");
writeFileSync(retained, "outside the ephemeral owner");
const children = [];
async function start(keepAlive) {
  const child = spawnOwnedSidecar(
    process.execPath,
    [
      "-e",
      `
    const fs = require('node:fs');
    const path = require('node:path');
    const root = process.env.TEMP;
    if (root !== process.env.TMP || root !== process.env.TMPDIR) process.exit(2);
    const extraction = path.join(root, '_MEI_fixture');
    fs.mkdirSync(extraction);
    fs.writeFileSync(path.join(extraction, 'library.bin'), 'regenerable runtime');
    console.log(JSON.stringify({root, inherited: process.env.LUMORA_OWNER_TEST}));
    ${keepAlive ? "setInterval(() => {}, 1000);" : ""}
  `,
    ],
    {
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      env: { ...process.env, LUMORA_OWNER_TEST: "preserved" },
    },
  );
  children.push(child);
  child.stderr.resume();
  const [chunk] = await once(child.stdout, "data");
  const message = JSON.parse(chunk.toString());
  assert.equal(message.inherited, "preserved");
  assert.notEqual(message.root, tmpdir());
  assert.equal(dirname(message.root), dirname(fixture));
  return { child, root: message.root };
}
try {
  if (process.platform !== "win32") {
    // No real PID is signalled here. A closed child is insufficient while its
    // process group remains unconfirmed, including Darwin's transient EPERM.
    const originalKill = process.kill;
    const retired = Object.assign(new EventEmitter(), {
      pid: 1_000_000_000,
      exitCode: 0,
      signalCode: null,
      stdout: { destroyed: true },
      stderr: { destroyed: true },
    });
    let probes = 0;
    let probeError = "EPERM";
    let eventuallyMissing = true;
    process.kill = (pid, signal) => {
      assert.equal(pid, -retired.pid);
      if (signal === "SIGTERM") return true;
      assert.equal(signal, 0);
      probes += 1;
      throw Object.assign(new Error("scripted process-group state"), {
        code: eventuallyMissing && probes > 3 ? "ESRCH" : probeError,
      });
    };
    try {
      await stopOwnedProcess(retired);
      assert.equal(probes, 4, "EPERM must not be treated as a missing group");
      eventuallyMissing = false;
      probes = 0;
      await assert.rejects(
        stopOwnedProcess(retired),
        /recovery.owner_stop_failed/,
      );
      assert.ok(probes > 1, "Persistent EPERM must exhaust the bounded wait");
      probeError = "EIO";
      probes = 0;
      await assert.rejects(
        stopOwnedProcess(retired),
        /recovery.owner_stop_failed/,
      );
      assert.equal(probes, 1, "Unexpected probe errors must still fail closed");
    } finally {
      process.kill = originalKill;
    }
  }
  const first = await start(true);
  const second = await start(true);
  assert.notEqual(first.root, second.root);
  await stopOwnedProcess(first.child);
  assert.equal(existsSync(first.root), false);
  assert.equal(existsSync(second.root), true);
  process.kill(second.child.pid, 0);
  await stopOwnedProcess(second.child);
  assert.equal(existsSync(second.root), false);
  await stopOwnedProcess(second.child);

  const natural = await start(false);
  await waitForOwnedProcessCleanup(natural.child);
  assert.equal(existsSync(natural.root), false);

  const failed = spawnOwnedSidecar(join(fixture, "missing-executable"), [], {
    shell: false,
    windowsHide: true,
  });
  failed.on("error", () => {});
  await waitForOwnedProcessCleanup(failed);
  assert.equal(readFileSync(retained, "utf8"), "outside the ephemeral owner");
  console.log(
    "Owned sidecar temp: forced/natural/error exit, independent owners and retained business sentinel passed.",
  );
} finally {
  for (const child of children) await stopOwnedProcess(child);
  rmSync(fixture, { recursive: true, force: true });
}
