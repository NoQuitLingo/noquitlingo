import { createHash, randomUUID } from "node:crypto";
import { createReadStream, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, rename, rm, statfs } from "node:fs/promises";
import { join, resolve } from "node:path";

const helperVersion = "0.6.0";

// Source revisions are the Cohere commits cited by the pinned conversion cards.
export const modelCatalog = {
  nano: {
    id: "nano",
    bytes: 527_797_280,
    sha256: "2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89",
    sourceRevision: "f99c59783033a47d6258fc658ed64b6e5be9c2de",
    conversionRevision: "e964315c3683c5c767418452ccce0819f455ac11",
    url: "https://huggingface.co/handy-computer/cohere-transcribe-2.0-nano-gguf/resolve/e964315c3683c5c767418452ccce0819f455ac11/cohere-transcribe-2.0-nano-Q8_0.gguf",
    helperVersion,
  },
  full: {
    id: "full",
    bytes: 2_352_361_856,
    sha256: "5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca",
    sourceRevision: "2562dea0dd1c526a942d5e5c2b53a2af53d8b401",
    conversionRevision: "c5ee570b152bafdede71a08da15a10526d889209",
    url: "https://huggingface.co/handy-computer/cohere-transcribe-2.0-gguf/resolve/c5ee570b152bafdede71a08da15a10526d889209/cohere-transcribe-2.0-Q8_0.gguf",
    helperVersion,
  },
} as const;

export type ModelId = keyof typeof modelCatalog;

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

async function* download(
  model: (typeof modelCatalog)[ModelId],
  signal: AbortSignal,
  progress: (received: number) => void,
) {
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
    let received = 0;
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      signal.throwIfAborted();
      received += chunk.value.byteLength;
      if (received > model.bytes) throw new Error("Oversized model download");
      progress(received);
      yield chunk.value;
    }
  } finally {
    await reader?.cancel().catch(() => undefined);
  }
}

async function inspect(path: string) {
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

export class PodcastModels {
  private readonly directory: string;
  private readonly checked = new Map<ModelId, BigIntStats>();

  constructor(directory: string) {
    this.directory = resolve(directory);
  }

  private async path(id: ModelId, create = false) {
    if (id !== "nano" && id !== "full") throw new Error("Invalid model ID");
    if (create) await mkdir(this.directory, { recursive: true });
    const directory = await inspect(this.directory);
    if (directory && !directory.isDirectory())
      throw new Error("Invalid model directory");
    return join(this.directory, `${id}.gguf`);
  }

  private async verify(id: ModelId, path: string, signal?: AbortSignal) {
    const model = modelCatalog[id];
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

  async status(): Promise<
    Array<{ id: ModelId; bytes: number; installed: boolean }>
  > {
    return Promise.all(
      Object.values(modelCatalog).map(async ({ id, bytes }) => ({
        id,
        bytes,
        installed: await this.verify(id, await this.path(id)),
      })),
    );
  }

  async install(
    id: ModelId,
    signal: AbortSignal,
    progress: (received: number) => void,
  ): Promise<void> {
    signal.throwIfAborted();
    const destination = await this.path(id, true);
    const model = modelCatalog[id];
    const { bavail, bsize } = await statfs(this.directory);
    if (bavail * bsize < model.bytes)
      throw new Error("Insufficient disk space");
    signal.throwIfAborted();
    const partial = `${destination}.${randomUUID()}.part`;
    const file = await open(partial, "wx", 0o600);
    try {
      try {
        await file.writeFile(download(model, signal, progress), { signal });
        await file.sync();
      } finally {
        await file.close();
      }
      if (!(await this.verify(id, partial, signal)))
        throw new Error("Invalid model download");
      signal.throwIfAborted();
      await rename(partial, destination);
    } catch (error) {
      await rm(partial, { force: true });
      throw error;
    }
  }

  async remove(id: ModelId): Promise<void> {
    await rm(await this.path(id), { force: true });
    this.checked.delete(id);
  }

  async verifiedPath(id: ModelId, signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    const path = await this.path(id);
    if (!(await this.verify(id, path, signal)))
      throw new Error("Missing or invalid model");
    signal.throwIfAborted();
    return path;
  }
}
