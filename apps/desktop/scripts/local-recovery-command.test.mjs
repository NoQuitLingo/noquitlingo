import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  mkdtempSync,
  rmSync,
  existsSync,
  readFileSync,
  mkdirSync,
  writeFileSync,
  readdirSync,
  symlinkSync,
  unlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import {
  runLocalRecoveryCommand,
  resolveLocalRecoveryCommand,
  beginLocalRecoveryInstallation,
  quarantineLocalReadCaches,
} from "../out/main/localRecoveryCommand.js";
import { stopOwnedProcess } from "../out/main/ownedProcess.js";

const root = fileURLToPath(new URL("../../..", import.meta.url)).replace(
  /[\\/]$/,
  "",
);
const temporary = mkdtempSync(join(tmpdir(), "lumora-recovery-command-"));
try {
  const caches = join(temporary, "cache");
  mkdirSync(join(caches, "client-media"), { recursive: true });
  writeFileSync(join(caches, "client-read.sqlite"), "damaged disposable index");
  writeFileSync(
    join(caches, "client-media", "media-index.sqlite"),
    "damaged media index",
  );
  writeFileSync(join(caches, "explicit-audio.bin"), "keep explicit download");
  writeFileSync(join(temporary, "lumoralingo.sqlite"), "never touch profile");
  quarantineLocalReadCaches(temporary);
  const quarantine = readdirSync(caches).find((name) =>
    name.startsWith("recovery-quarantine-"),
  );
  assert.ok(quarantine);
  assert.equal(
    readFileSync(join(caches, quarantine, "client-read.sqlite"), "utf8"),
    "damaged disposable index",
  );
  assert.equal(existsSync(join(caches, "client-read.sqlite")), false);
  assert.equal(existsSync(join(caches, "client-media")), false);
  assert.equal(
    readFileSync(join(temporary, "lumoralingo.sqlite"), "utf8"),
    "never touch profile",
  );
  assert.equal(
    readFileSync(join(caches, "explicit-audio.bin"), "utf8"),
    "keep explicit download",
  );
  const outside = join(temporary, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "retained.txt"), "keep symlink target");
  symlinkSync(
    outside,
    join(caches, "client-media"),
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.throws(() => quarantineLocalReadCaches(temporary), /invalid_request/);
  // Unlink only the symlink created above, never follow it recursively.
  unlinkSync(join(caches, "client-media"));
  assert.equal(
    readFileSync(join(outside, "retained.txt"), "utf8"),
    "keep symlink target",
  );
  const command = resolveLocalRecoveryCommand({
    isPackaged: false,
    resourcesPath: temporary,
    appPath: join(root, "apps/desktop"),
    cwd: root,
  });
  assert.equal(
    command.executable,
    join(
      root,
      ".venv",
      process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
    ),
  );
  const result = await runLocalRecoveryCommand(command, {
    operation: "recover",
    user_data: temporary,
  });
  assert.deepEqual(result, { ok: true, result: { state: "none" } });
  const intentId = beginLocalRecoveryInstallation(temporary);
  const intentPath = join(temporary, "local/recovery-install-intent.json");
  assert.deepEqual(JSON.parse(readFileSync(intentPath, "utf8")), {
    id: intentId,
  });
  assert.throws(() => beginLocalRecoveryInstallation(temporary));
  assert.equal(
    (
      await runLocalRecoveryCommand(command, {
        operation: "recover",
        user_data: temporary,
      })
    ).ok,
    true,
  );
  assert.equal(existsSync(intentPath), false);
  assert.deepEqual(
    await runLocalRecoveryCommand(command, {
      operation: "install",
      user_data: temporary,
      stage_id: "local-recovery-stage-abcdefgh",
      intent_id: intentId,
    }),
    { ok: false, code: "recovery.install_cancelled" },
  );
  const invalid = await runLocalRecoveryCommand(command, {
    operation: "invalid",
    user_data: temporary,
    secret: "never echo this",
  });
  assert.deepEqual(invalid, { ok: false, code: "recovery.invalid_request" });
  const node = (script) => ({
    executable: process.execPath,
    args: ["-e", script],
  });
  assert.deepEqual(
    await runLocalRecoveryCommand(
      node(
        "process.stdin.resume(); process.stdin.on('end', () => console.log(JSON.stringify({ok:true,result:{name:'本地身份'}})))",
      ),
      {},
    ),
    { ok: true, result: { name: "本地身份" } },
  );
  assert.deepEqual(
    await runLocalRecoveryCommand(node("console.log('not a JSON report')"), {}),
    { ok: false, code: "recovery.invalid_response" },
  );
  assert.deepEqual(
    await runLocalRecoveryCommand(
      node(
        "process.stdout.write('x'.repeat(128 * 1024)); setInterval(() => {}, 1000)",
      ),
      {},
    ),
    { ok: false, code: "recovery.invalid_response" },
  );
  assert.deepEqual(
    await runLocalRecoveryCommand(
      node("setInterval(() => {}, 1000)"),
      {},
      { timeoutMs: 100 },
    ),
    { ok: false, code: "recovery.timeout" },
  );
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    detached: process.platform !== "win32",
    windowsHide: true,
    stdio: "pipe",
  });
  await once(child, "spawn");
  try {
    await stopOwnedProcess(child);
    assert.ok(child.exitCode !== null || child.signalCode !== null);
    assert.equal(child.stdout.destroyed, true);
  } finally {
    if (child.exitCode === null && child.signalCode === null)
      await stopOwnedProcess(child);
  }
  console.log("Local recovery worker and confirmed process shutdown passed.");
} finally {
  // Exact mkdtemp directory created above; no application/user data is involved.
  assert.equal(
    temporary.startsWith(join(tmpdir(), "lumora-recovery-command-")),
    true,
  );
  rmSync(temporary, { recursive: true, force: true });
}
