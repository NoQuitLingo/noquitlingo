import { compactCrops } from "./models";
import { availableParallelism } from "node:os";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { type ChildProcessWithoutNullStreams } from "node:child_process";
import { spawnOwnedSidecar, stopOwnedProcess } from "../ownedProcess";

export function resolveComicHelper(resources: string) {
  const helper = join(
    resources,
    "comic-ocr",
    `${process.platform}-${process.arch}`,
    process.platform === "win32" ? "comic-ocr.exe" : "comic-ocr",
  );
  return existsSync(helper) ? helper : undefined;
}

// One page at a time. The Rust helper never sees an account, token, URL or
// document path. Kill it to interrupt synchronous model loading or inference.
export class ComicEngine {
  private child?: ChildProcessWithoutNullStreams;
  private idle?: NodeJS.Timeout;
  private stopping = Promise.resolve();
  private readonly executable: string;
  constructor(executable: string) {
    this.executable = executable;
  }

  async stop() {
    clearTimeout(this.idle);
    const child = this.child;
    this.child = undefined;
    if (child) this.stopping = stopOwnedProcess(child);
    await this.stopping;
  }

  private start(dirs: string[]) {
    const env: NodeJS.ProcessEnv = {
      ...(compactCrops && { COMIC_OCR_COMPACT_CROPS: "1" }),
      RAYON_NUM_THREADS: String(
        Math.max(1, Math.min(6, availableParallelism() - 1)),
      ),
      ...(process.platform === "linux" && { MALLOC_ARENA_MAX: "2" }),
    };
    for (const key of ["PATH", "SystemRoot", "WINDIR", "LANG", "SystemDrive"]) {
      if (process.env[key]) env[key] = process.env[key];
    }
    const child = spawnOwnedSidecar(this.executable, dirs, {
      windowsHide: true,
      detached: process.platform !== "win32",
      env,
    });
    // Child diagnostics can contain page data. Drain them without logging.
    child.stderr.resume();
    const failed = () => {
      if (this.child === child) this.child = undefined;
    };
    child.stdin.on("error", () => child.kill());
    child.stdout.on("error", () => child.kill());
    child.once("error", failed);
    child.once("close", failed);
    this.child = child;
    return child;
  }

  async scan(
    dirs: string[],
    image: Uint8Array,
    signal: AbortSignal,
  ): Promise<unknown> {
    clearTimeout(this.idle);
    await this.stopping;
    signal.throwIfAborted();
    const child = this.child ?? this.start(dirs);
    try {
      const line = await new Promise<string>((resolve, reject) => {
        const chunks: Buffer[] = [];
        let length = 0;
        const timer = setTimeout(failed, 10 * 60_000);
        function cleanup() {
          clearTimeout(timer);
          signal.removeEventListener("abort", failed);
          child.off("close", failed);
          child.off("error", failed);
          child.stdout.off("data", data);
        }
        function failed() {
          cleanup();
          reject(new Error("Comic OCR interrupted"));
        }
        function data(chunk: Buffer) {
          length += chunk.length;
          if (length > 4 * 1024 * 1024) return failed();
          chunks.push(chunk);
          const end = chunk.indexOf(10);
          if (end === -1) return;
          if (end !== chunk.length - 1) return failed();
          cleanup();
          resolve(Buffer.concat(chunks).toString("utf8"));
        }
        child.once("close", failed);
        child.once("error", failed);
        child.stdout.on("data", data);
        signal.addEventListener("abort", failed, { once: true });
        const header = Buffer.alloc(4);
        header.writeUInt32LE(image.byteLength);
        child.stdin.write(header);
        child.stdin.write(image);
      });
      signal.throwIfAborted();
      const result = JSON.parse(line);
      if (result.error) throw new Error("Comic OCR could not read the page");
      this.idle = setTimeout(() => void this.stop().catch(() => {}), 90_000);
      return result;
    } catch (error) {
      await this.stop();
      throw error;
    }
  }
}
