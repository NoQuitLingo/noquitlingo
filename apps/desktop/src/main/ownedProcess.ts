import {
  spawn,
  type ChildProcess,
  type ChildProcessWithoutNullStreams,
  type SpawnOptions,
} from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedChildEnv } from "./isolatedChildEnv.mjs";

const temporaryCleanup = new WeakMap<ChildProcess, Promise<void>>();

/** One-file workers can lose their bootloader's cleanup when their tree is
 * terminated on Windows. Own a fresh temporary directory for this process only;
 * never discover or sweep the shared OS temp directory. */
export function spawnOwnedSidecar(
  command: string,
  args: string[],
  options: Omit<SpawnOptions, "stdio">,
): ChildProcessWithoutNullStreams {
  const directory = mkdtempSync(
    join(realpathSync(tmpdir()), "noquitlingo-sidecar-"),
  );
  let child: ChildProcessWithoutNullStreams;
  try {
    child = spawn(command, args, {
      ...options,
      stdio: "pipe",
      env: {
        ...(options.env ?? isolatedChildEnv(process.env)),
        TEMP: directory,
        TMP: directory,
        TMPDIR: directory,
      },
    });
  } catch (error) {
    rmSync(directory, { recursive: true, force: true });
    throw error;
  }
  temporaryCleanup.set(
    child,
    new Promise<void>((resolve) => {
      child.once("close", () => {
        void rm(directory, {
          recursive: true,
          force: true,
          maxRetries: 3,
          retryDelay: 100,
        })
          .catch(() => {
            // Temporary cleanup must not turn a successful business command
            // into a failure; keep diagnostics bounded and free of file paths.
            console.warn("[desktop] sidecar.temporary_cleanup_failed");
          })
          .finally(resolve);
      });
    }),
  );
  return child;
}

export async function waitForOwnedProcessCleanup(
  child: ChildProcess,
): Promise<void> {
  await temporaryCleanup.get(child);
}

/** Stop only our child/process group and confirm exit, not merely signal delivery. */
export async function stopOwnedProcess(
  child: ChildProcess,
  windowsStdinStop?: { onFallback(): void },
): Promise<void> {
  const pid = child.pid;
  if (!pid) {
    if (child.exitCode !== null || child.signalCode !== null)
      return waitForOwnedProcessCleanup(child);
    throw new Error("recovery.owner_stop_failed");
  }
  const deadline = Date.now() + 15_000;
  let closed =
    (child.exitCode !== null || child.signalCode !== null) &&
    (!child.stdout || child.stdout.destroyed) &&
    (!child.stderr || child.stderr.destroyed);
  const onClose = () => {
    closed = true;
  };
  child.once("close", onClose);
  try {
    if (process.platform === "win32") {
      if (closed) return;
      if (windowsStdinStop) {
        // Only opt-in long-lived services treat EOF as a shutdown request.
        // Leave the rest of the original stop budget for tree termination.
        child.stdin?.end();
        const graceDeadline = Date.now() + 10_000;
        while (!closed && Date.now() < graceDeadline)
          await new Promise((resolve) => setTimeout(resolve, 50));
        if (closed) return;
        windowsStdinStop.onFallback();
      }
      await new Promise<void>((resolve, reject) => {
        const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
          windowsHide: true,
          env: isolatedChildEnv(process.env),
          stdio: "ignore",
          shell: false,
        });
        const timer = setTimeout(
          () => {
            killer.kill();
            reject(new Error("recovery.owner_stop_failed"));
          },
          Math.max(0, Math.min(10_000, deadline - Date.now())),
        );
        killer.once("error", () => {
          clearTimeout(timer);
          reject(new Error("recovery.owner_stop_failed"));
        });
        killer.once("close", (code) => {
          clearTimeout(timer);
          if (code === 0 || closed) resolve();
          else reject(new Error("recovery.owner_stop_failed"));
        });
      });
      if (closed) return;
    } else {
      try {
        process.kill(-pid, "SIGTERM");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ESRCH")
          throw new Error("recovery.owner_stop_failed");
      }
    }
    while (Date.now() < deadline) {
      let groupAlive = false;
      if (process.platform !== "win32") {
        try {
          process.kill(-pid, 0);
          groupAlive = true;
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code;
          // Darwin can report EPERM while a terminated group is being reaped.
          // Unknown liveness is not successful shutdown: continue waiting for
          // ESRCH and closed pipes, and fail closed if the deadline expires.
          if (code === "EPERM") groupAlive = true;
          else if (code !== "ESRCH")
            throw new Error("recovery.owner_stop_failed");
        }
      }
      if (closed && !groupAlive) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("recovery.owner_stop_failed");
  } finally {
    child.off("close", onClose);
    if (closed) await waitForOwnedProcessCleanup(child);
  }
}
