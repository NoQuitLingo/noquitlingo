import { createHash, randomUUID } from "node:crypto";
import { createReadStream, type BigIntStats } from "node:fs";
import { lstat, open, rename, rm, statfs } from "node:fs/promises";
import { join, resolve } from "node:path";
import { cachedModelFiles } from "./podcastTranscription/huggingFaceCache";

export type ModelFile = {
  name: string;
  repository: string;
  revision: string;
  remote: string;
  bytes: number;
  sha256: string;
  url: string;
};

export function artifact(
  name: string,
  repository: string,
  revision: string,
  remote: string,
  bytes: number,
  sha256: string,
): ModelFile {
  return {
    name,
    repository,
    revision,
    remote,
    bytes,
    sha256,
    url: `https://huggingface.co/${repository}/resolve/${revision}/${remote}`,
  };
}

const downloadHosts = new Set([
  "huggingface.co",
  "us.aws.cdn.hf.co",
  "cas-bridge.xethub.hf.co",
]);

async function request(url: URL, signal: AbortSignal): Promise<Response> {
  for (let hop = 0; hop <= 4; hop++) {
    signal.throwIfAborted();
    if (
      url.protocol !== "https:" ||
      !downloadHosts.has(url.host) ||
      url.username ||
      url.password ||
      url.hash
    )
      throw new Error("Unapproved model download URL");
    const response = await fetch(url.href, {
      signal,
      redirect: "manual",
      credentials: "omit",
      headers: { "Accept-Encoding": "identity" },
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get("location");
    if (!location) break;
    url = new URL(location, url);
  }
  throw new Error("Invalid model download redirect");
}

async function* download(model: ModelFile, signal: AbortSignal) {
  const response = await request(new URL(model.url), signal);
  const reader = response.body?.getReader();
  try {
    const length = response.headers.get("content-length");
    const encoding = response.headers.get("content-encoding");
    if (
      response.status !== 200 ||
      !reader ||
      (length !== null && length !== String(model.bytes)) ||
      (encoding !== null && encoding.toLowerCase() !== "identity")
    )
      throw new Error("Unexpected model download response");
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      yield chunk.value;
    }
  } finally {
    await reader?.cancel().catch(() => undefined);
  }
}

export async function inspect(path: string) {
  try {
    return await lstat(path, { bigint: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

function sameFile(before: BigIntStats, after?: BigIntStats) {
  return (
    after?.isFile() &&
    before.dev === after.dev &&
    before.ino === after.ino &&
    before.ctimeNs === after.ctimeNs &&
    before.mtimeNs === after.mtimeNs &&
    before.size === after.size
  );
}

export class VerifiedModelFiles {
  protected readonly directory: string;
  protected readonly checked = new Map<string, BigIntStats>();

  constructor(directory: string) {
    this.directory = resolve(directory);
  }

  protected async verify(model: ModelFile, path: string, signal?: AbortSignal) {
    const id = model.name;
    const before = await inspect(path);
    if (!before?.isFile() || before.size !== BigInt(model.bytes)) return false;
    // Only status polls can reuse a check. Every install and inference rehashes.
    if (!signal && sameFile(before, this.checked.get(id))) return true;
    this.checked.delete(id);
    const digest = createHash("sha256");
    const input = createReadStream(path, {
      signal,
      highWaterMark: 1024 * 1024,
      end: model.bytes - 1,
    });
    for await (const chunk of input) digest.update(chunk);
    if (
      digest.digest("hex") !== model.sha256 ||
      !sameFile(before, await inspect(path))
    )
      return false;
    this.checked.set(id, before);
    return true;
  }

  private async stage(
    model: ModelFile,
    path: string,
    signal: AbortSignal,
    chunks: AsyncIterable<Uint8Array>,
    progress: (received: number) => void,
  ) {
    const partial = `${path}.${randomUUID()}.part`;
    const file = await open(partial, "wx", 0o600);
    let verified = false;
    try {
      try {
        let received = 0;
        for await (const chunk of chunks) {
          signal.throwIfAborted();
          received += chunk.byteLength;
          if (received > model.bytes)
            throw new Error("Oversized model download");
          await file.writeFile(chunk, { signal });
          if (received < model.bytes) progress(received);
        }
        await file.sync();
      } finally {
        await file.close();
      }
      verified = await this.verify(model, partial, signal);
      if (verified) return partial;
    } finally {
      if (!verified) await rm(partial, { force: true });
    }
  }

  protected async installFiles(
    files: { model: ModelFile; path: string }[],
    signal: AbortSignal,
    progress: (received: number) => void,
  ): Promise<void> {
    signal.throwIfAborted();
    const pending: typeof files = [];
    let completed = 0;
    for (const file of files) {
      if (await this.verify(file.model, file.path, signal))
        completed += file.model.bytes;
      else pending.push(file);
    }
    if (completed) progress(completed);
    signal.throwIfAborted();
    if (!pending.length) return;
    const { bavail, bsize } = await statfs(this.directory);
    if (bavail * bsize < pending.reduce((n, f) => n + f.model.bytes, 0))
      throw new Error("Insufficient disk space");
    const staged: { partial: string; path: string }[] = [];
    try {
      for (const { model, path } of pending) {
        signal.throwIfAborted();
        const stage = (chunks: AsyncIterable<Uint8Array>) =>
          this.stage(model, path, signal, chunks, (n) =>
            progress(completed + n),
          );
        let partial: string | undefined;
        for await (const cached of cachedModelFiles(model, signal)) {
          partial = await stage(cached);
          if (partial) break;
        }
        if (!partial) {
          signal.throwIfAborted();
          partial = await stage(download(model, signal));
          if (!partial) throw new Error("Invalid model download");
        }
        staged.push({ partial, path });
        completed += model.bytes;
        progress(completed);
      }
      signal.throwIfAborted();
      // Publish only after the full set verifies, primary file last if replaced.
      for (const { partial, path } of staged.reverse())
        await rename(partial, path);
    } catch (error) {
      await Promise.all(
        staged.map(({ partial }) => rm(partial, { force: true })),
      );
      throw error;
    }
  }
}
