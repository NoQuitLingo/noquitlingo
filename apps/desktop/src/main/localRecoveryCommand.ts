import {
  existsSync,
  lstatSync,
  mkdirSync,
  openSync,
  writeFileSync,
  fsyncSync,
  closeSync,
  renameSync,
} from "node:fs";
import { randomUUID } from "node:crypto";
import { isAbsolute, join, resolve } from "node:path";
import { isolatedChildEnv } from "./isolatedChildEnv.mjs";
import {
  spawnOwnedSidecar,
  stopOwnedProcess,
  waitForOwnedProcessCleanup,
} from "./ownedProcess";

export type RecoveryCommand = {
  executable: string;
  args: string[];
  cwd?: string;
};
export type RecoveryCommandResult =
  { ok: true; result: Record<string, unknown> } | { ok: false; code: string };

/** Last-resort retirement of disposable caches, after every cache owner closed.
 * Fixed names only; preserve the old bytes and never touch downloads/accounts. */
export function quarantineLocalReadCaches(userData: string): void {
  if (!isAbsolute(userData) || lstatSync(userData).isSymbolicLink())
    throw new Error("recovery.invalid_request");
  const cacheRoot = join(userData, "cache");
  if (!existsSync(cacheRoot)) return;
  if (
    !lstatSync(cacheRoot).isDirectory() ||
    lstatSync(cacheRoot).isSymbolicLink()
  )
    throw new Error("recovery.invalid_request");
  const names = [
    "client-read.sqlite",
    "client-read.sqlite-wal",
    "client-read.sqlite-shm",
    "client-read.sqlite-journal",
    "client-media",
  ];
  const existing = names.filter((name) => existsSync(join(cacheRoot, name)));
  for (const name of existing) {
    const stat = lstatSync(join(cacheRoot, name));
    if (
      stat.isSymbolicLink() ||
      (name === "client-media" ? !stat.isDirectory() : !stat.isFile())
    )
      throw new Error("recovery.invalid_request");
  }
  if (!existing.length) return;
  const bank = join(cacheRoot, `recovery-quarantine-${randomUUID()}`);
  mkdirSync(bank, { mode: 0o700 });
  for (const name of existing)
    renameSync(join(cacheRoot, name), join(bank, name));
}

/** Persist before spawning an installing worker, including before its first
 * instruction. Startup can then cancel a delayed worker or wait for its lock. */
export function beginLocalRecoveryInstallation(userData: string): string {
  if (!isAbsolute(userData) || lstatSync(userData).isSymbolicLink())
    throw new Error("recovery.invalid_request");
  const local = join(userData, "local");
  if (!existsSync(local)) mkdirSync(local);
  if (lstatSync(local).isSymbolicLink())
    throw new Error("recovery.invalid_request");
  const identifier = randomUUID().replaceAll("-", "");
  const descriptor = openSync(
    join(local, "recovery-install-intent.json"),
    "wx",
    0o600,
  );
  try {
    writeFileSync(descriptor, JSON.stringify({ id: identifier }));
    fsyncSync(descriptor);
  } finally {
    closeSync(descriptor);
  }
  if (process.platform !== "win32") {
    const directory = openSync(local, "r");
    try {
      fsyncSync(directory);
    } finally {
      closeSync(directory);
    }
  }
  return identifier;
}

/** Resolve an executable, never concatenate paths into a shell command. */
export function resolveLocalRecoveryCommand(options: {
  isPackaged: boolean;
  resourcesPath: string;
  appPath: string;
  cwd: string;
}): RecoveryCommand {
  if (options.isPackaged) {
    const executable = join(
      options.resourcesPath,
      "backend",
      process.platform === "win32"
        ? "noquitlingo-backend.exe"
        : "noquitlingo-backend",
    );
    if (!existsSync(executable)) throw new Error("recovery.launcher_missing");
    return { executable, args: ["--local-recovery"] };
  }
  const roots = [
    options.cwd,
    options.appPath,
    resolve(options.appPath, "../.."),
  ];
  for (const root of roots) {
    const executable = join(
      root,
      ".venv",
      process.platform === "win32" ? "Scripts/python.exe" : "bin/python",
    );
    if (
      existsSync(join(root, "scripts/desktop_sidecar_backend.py")) &&
      existsSync(executable)
    ) {
      return {
        executable,
        args: ["-m", "scripts.desktop_sidecar_backend", "--local-recovery"],
        cwd: root,
      };
    }
  }
  throw new Error("recovery.launcher_missing");
}

/** Short-lived local worker; stderr is drained but never exposed as product copy. */
export function runLocalRecoveryCommand(
  command: RecoveryCommand,
  request: Record<string, unknown>,
  options: { timeoutMs?: number } = {},
): Promise<RecoveryCommandResult> {
  const payload = JSON.stringify(request);
  if (
    !isAbsolute(command.executable) ||
    Buffer.byteLength(payload) > 1024 * 1024
  ) {
    return Promise.resolve({ ok: false, code: "recovery.invalid_request" });
  }
  return new Promise((resolveResult) => {
    const child = spawnOwnedSidecar(command.executable, command.args, {
      cwd: command.cwd,
      shell: false,
      windowsHide: true,
      detached: process.platform !== "win32",
      env: { ...isolatedChildEnv(process.env), PYTHONUTF8: "1" },
    });
    let settled = false;
    let aborting = false;
    let output = "";
    let outputBytes = 0;
    const finish = (result: RecoveryCommandResult) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolveResult(result);
    };
    const abort = (code: string) => {
      if (settled || aborting) return;
      aborting = true;
      // No install/startup caller may reopen owners while this worker can write.
      void stopOwnedProcess(child).then(
        () => finish({ ok: false, code }),
        () => finish({ ok: false, code: "recovery.owner_stop_failed" }),
      );
    };
    const timer = setTimeout(
      () => abort("recovery.timeout"),
      options.timeoutMs ?? 1_800_000,
    );
    child.stderr.resume();
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => {
      outputBytes += Buffer.byteLength(chunk);
      if (outputBytes > 64 * 1024) {
        abort("recovery.invalid_response");
        return;
      }
      output += chunk;
    });
    child.once("error", async () => {
      await waitForOwnedProcessCleanup(child);
      finish({ ok: false, code: "recovery.launcher_missing" });
    });
    child.stdin.on("error", () => {
      /* Close/error handles early worker exit. */
    });
    child.once("close", async (code) => {
      await waitForOwnedProcessCleanup(child);
      if (settled || aborting) return;
      try {
        const value = JSON.parse(output) as RecoveryCommandResult;
        if (
          value?.ok === true &&
          code === 0 &&
          value.result &&
          typeof value.result === "object" &&
          !Array.isArray(value.result)
        ) {
          finish({ ok: true, result: value.result });
        } else if (
          value?.ok === false &&
          typeof value.code === "string" &&
          /^recovery\.[a-z_]{1,50}$/.test(value.code)
        ) {
          finish({ ok: false, code: value.code });
        } else finish({ ok: false, code: "recovery.invalid_response" });
      } catch {
        finish({ ok: false, code: "recovery.invalid_response" });
      }
    });
    child.stdin.end(payload);
  });
}
