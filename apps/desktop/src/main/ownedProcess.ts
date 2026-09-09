import { spawn, type ChildProcess } from "node:child_process";

/** Stop only our child/process group and confirm exit, not merely signal delivery. */
export async function stopOwnedProcess(child: ChildProcess): Promise<void> {
  const pid = child.pid;
  if (!pid) {
    if (child.exitCode !== null || child.signalCode !== null) return;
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
      await new Promise<void>((resolve, reject) => {
        const killer = spawn("taskkill", ["/pid", String(pid), "/t", "/f"], {
          windowsHide: true,
          stdio: "ignore",
          shell: false,
        });
        const timer = setTimeout(() => {
          killer.kill();
          reject(new Error("recovery.owner_stop_failed"));
        }, 10_000);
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
          if ((error as NodeJS.ErrnoException).code !== "ESRCH")
            throw new Error("recovery.owner_stop_failed");
        }
      }
      if (closed && !groupAlive) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("recovery.owner_stop_failed");
  } finally {
    child.off("close", onClose);
  }
}
