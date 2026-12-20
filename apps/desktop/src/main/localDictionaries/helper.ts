import { spawn } from "node:child_process";
import { isolatedChildEnv } from "../isolatedChildEnv.mjs";
export class DictionaryHostError extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
/** A disposable, exclusively-owned reader process: one MDX or one MDD, no
 * shared Windows cursors. Abort/timeout reaps the process before resolving. */
export function runDictionaryHelper(
  executable: string,
  command: Record<string, unknown>,
  signal: AbortSignal,
  input?: Uint8Array,
): Promise<{ data: any; bytes?: Buffer }> {
  if (
    input &&
    (input.length > 8 * 1024 * 1024 ||
      command.operation !== "decode-speex" ||
      command.bytes !== input.length)
  )
    return Promise.reject(new DictionaryHostError("invalid-request"));
  if (signal.aborted)
    return Promise.reject(new DictionaryHostError("cancelled"));
  return new Promise((resolve, reject) => {
    const child = spawn(executable, [], {
      env: isolatedChildEnv(process.env),
      stdio: ["pipe", "pipe", "ignore"],
      windowsHide: true,
    });
    const chunks: Buffer[] = [];
    let size = 0;
    let error: DictionaryHostError | undefined;
    const abort = () => {
      error = new DictionaryHostError("cancelled");
      child.kill();
    };
    const timer = setTimeout(
      () => {
        error = new DictionaryHostError("worker-failed");
        child.kill();
      },
      command.operation === "build-index" ? 300_000 : 30_000,
    );
    signal.addEventListener("abort", abort, { once: true });
    child.stdout.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 16 * 1024 * 1024) {
        error = new DictionaryHostError("limit-exceeded");
        child.kill();
      } else chunks.push(chunk);
    });
    child.on("error", () => {
      error = new DictionaryHostError("worker-failed");
    });
    child.stdin.on("error", () => {
      /* exit/abort is handled only after close */
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      signal.removeEventListener("abort", abort);
      if (signal.aborted) error = new DictionaryHostError("cancelled");
      if (error) {
        reject(error);
        return;
      }
      try {
        const output = Buffer.concat(chunks, size);
        const newline = output.indexOf(10);
        if (newline < 0) throw new DictionaryHostError("worker-failed");
        const result = JSON.parse(output.subarray(0, newline).toString("utf8"));
        if (result.status !== "ok" || code !== 0)
          throw new DictionaryHostError(
            typeof result.code === "string" ? result.code : "worker-failed",
          );
        const bytes = output.subarray(newline + 1);
        if (
          bytes.length &&
          (result.data?.bytes !== bytes.length ||
            bytes.length > 8 * 1024 * 1024)
        )
          throw new DictionaryHostError("worker-failed");
        resolve({ data: result.data, ...(bytes.length ? { bytes } : {}) });
      } catch (e) {
        reject(
          e instanceof DictionaryHostError
            ? e
            : new DictionaryHostError("worker-failed"),
        );
      }
    });
    child.stdin.write(JSON.stringify(command) + "\n");
    child.stdin.end(input);
  });
}
