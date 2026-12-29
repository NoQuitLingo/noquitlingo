import { createHash, randomUUID } from "node:crypto";
import { createReadStream, type BigIntStats } from "node:fs";
import { lstat, mkdir, open, rename, rm, statfs } from "node:fs/promises";
import { join, resolve } from "node:path";
import { cachedModelFiles } from "./huggingFaceCache";
import { supportsModel } from "./native/platform.mjs";
import type {
  PodcastModelId,
  PodcastModelStatus,
} from "../../shared/podcastTranscription";

const helperVersion = "0.6.0";

export type ModelFile = {
  name: string;
  repository: string;
  revision: string;
  remote: string;
  bytes: number;
  sha256: string;
  url: string;
};

function artifact(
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

const whisperRevision = "edaa852ec7e145841d8ffdb056a99866b5f0a478";
const whisperRepo = "Systran/faster-whisper-large-v3";
const alignerRevision = "c07281df297b9905d24a508279258cccf987a064";
const alignerRepo = "Qwen/Qwen3-ForcedAligner-0.6B-hf";
// One identity per dependency, independent of the recognizer that needs it.
const forcedAlignment = {
  weights: artifact(
    "qwen3-aligner-0.6b.safetensors",
    alignerRepo,
    alignerRevision,
    "model.safetensors",
    1_835_545_960,
    "00568245ceca5af1991d28562a75fe1ddc9bfeb041c27fda66947ea05c47fb86",
  ),
  tokenizer: artifact(
    "qwen3-aligner-0.6b.tokenizer.json",
    alignerRepo,
    alignerRevision,
    "tokenizer.json",
    11_429_842,
    "cadfb9cbd9ff8f4e309075ec6a71b063295ff796afb4b5dbc0fd2873fbb301f2",
  ),
};

export const modelCatalog = {
  nano: {
    id: "nano",
    sourceRevision: "f99c59783033a47d6258fc658ed64b6e5be9c2de",
    conversionRevision: "e964315c3683c5c767418452ccce0819f455ac11",
    helperVersion,
    model: artifact(
      "nano.gguf",
      "handy-computer/cohere-transcribe-2.0-nano-gguf",
      "e964315c3683c5c767418452ccce0819f455ac11",
      "cohere-transcribe-2.0-nano-Q8_0.gguf",
      527_797_280,
      "2afb16bce03e75f2c25aefc3dbc0eaba8734a98a6ddb3bba50147d6b6fcbcd89",
    ),
    dependencies: {},
  },
  full: {
    id: "full",
    sourceRevision: "2562dea0dd1c526a942d5e5c2b53a2af53d8b401",
    conversionRevision: "c5ee570b152bafdede71a08da15a10526d889209",
    helperVersion,
    model: artifact(
      "full.gguf",
      "handy-computer/cohere-transcribe-2.0-gguf",
      "c5ee570b152bafdede71a08da15a10526d889209",
      "cohere-transcribe-2.0-Q8_0.gguf",
      2_352_361_856,
      "5541edf296d1c2eac72aa299d653ad750dc1161c8986e1a3df560c3f1507d9ca",
    ),
    dependencies: {},
  },
  "faster-whisper-large-v3": {
    id: "faster-whisper-large-v3",
    sourceRevision: whisperRevision,
    conversionRevision: whisperRevision,
    helperVersion: "ctranslate2-4.9.5",
    model: artifact(
      "large-v3.model.bin",
      whisperRepo,
      whisperRevision,
      "model.bin",
      3_087_284_237,
      "69f74147e3334731bc3a76048724833325d2ec74642fb52620eda87352e3d4f1",
    ),
    dependencies: {
      config: artifact(
        "large-v3.config.json",
        whisperRepo,
        whisperRevision,
        "config.json",
        2394,
        "a9306624f5ec14270a014b647e5c316b6e03a662c369758d1b90697a7b0655b9",
      ),
      vocabulary: artifact(
        "large-v3.vocabulary.json",
        whisperRepo,
        whisperRevision,
        "vocabulary.json",
        1_068_114,
        "c69260f2ab26d659b7c398f9a2b2b48ed0df16c3b47d7326782fd9cba71690c1",
      ),
      vad: artifact(
        "silero-vad-v6.2.gguf",
        "handy-computer/silero-vad-v6.2-gguf",
        "a9b2d61c20ae4ddf3644edb34969e8185a485448",
        "silero-vad-v6.2-F32.gguf",
        1_241_056,
        "0d871a800c420fdd5d1b17a3aea4296d1c39608f0ff4a9295eb76457eb1c88e6",
      ),
    },
  },
  "fun-asr-nano-2512": {
    id: "fun-asr-nano-2512",
    sourceRevision: "a7088d620f755dcdca575b63db184c3ad55b2865",
    conversionRevision: "3f66330195d91d51e9a70703bd21e570bdb19d75",
    helperVersion,
    model: artifact(
      "fun-asr-nano-2512.gguf",
      "handy-computer/Fun-ASR-Nano-2512-gguf",
      "3f66330195d91d51e9a70703bd21e570bdb19d75",
      "Fun-ASR-Nano-2512-Q8_0.gguf",
      891_271_072,
      "ae53d84740fafc1ed5ab1703a3dde994926a2be3ea8bf0ec40588dfea44a245f",
    ),
    dependencies: {
      ctc: artifact(
        "fun-asr-nano-2512.ctc.onnx",
        "csukuangfj/sherpa-onnx-sense-voice-funasr-nano-int8-2025-12-17",
        "ebb95fbda2a034d9a8f3b2d2cba32c104b60bed3",
        "model.int8.onnx",
        263_531_902,
        "9dc6e72aa8bc6f5966cf2857a0ce3a425b1d72e91500e147d66329f407c017a1",
      ),
      tokenizer: artifact(
        "fun-asr-nano-2512.tiktoken",
        "FunAudioLLM/Fun-ASR-Nano-2512",
        "d6fa157fcbb0c19d5caac1db680ab2a00369f3cd",
        "multilingual.tiktoken",
        907_395,
        "747979631e813193436aabcff7c1c235d37de8097b71c563ec8b63b7a515c718",
      ),
    },
  },
  "qwen3-asr-1.7b": {
    id: "qwen3-asr-1.7b",
    sourceRevision: "7278e1e70fe206f11671096ffdd38061171dd6e5",
    conversionRevision: "0e0a596e3959c3f3f2ab7d443a5b6f0f4a4bba6f",
    helperVersion,
    model: artifact(
      "qwen3-asr-1.7b.gguf",
      "handy-computer/Qwen3-ASR-1.7B-gguf",
      "0e0a596e3959c3f3f2ab7d443a5b6f0f4a4bba6f",
      "Qwen3-ASR-1.7B-Q8_0.gguf",
      2_185_030_624,
      "9a0d81792dfea2d5f278b8a63deb3ea6e02139ce42c2301f32ea19c4f77526b7",
    ),
    dependencies: forcedAlignment,
  },
} as const satisfies {
  [K in PodcastModelId]: {
    id: K;
    sourceRevision: string;
    conversionRevision: string;
    helperVersion: string;
    model: ModelFile;
    dependencies: Record<string, ModelFile>;
  };
};

export type ModelId = keyof typeof modelCatalog;

export function modelId(value: unknown): ModelId {
  if (
    typeof value !== "string" ||
    !Object.hasOwn(modelCatalog, value) ||
    !supportsModel(process.platform, value)
  )
    throw new Error("Invalid model ID");
  return value as ModelId;
}

function modelFiles(id: ModelId): ModelFile[] {
  const model = modelCatalog[modelId(id)];
  return [model.model, ...Object.values(model.dependencies)];
}

export function modelsOverlap(left: ModelId, right: ModelId) {
  const files = modelFiles(left);
  return modelFiles(right).some((file) =>
    files.some((f) => f.name === file.name),
  );
}

export function modelBytes(id: ModelId) {
  return modelFiles(id).reduce((sum, file) => sum + file.bytes, 0);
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
  private readonly checked = new Map<string, BigIntStats>();

  constructor(directory: string) {
    this.directory = resolve(directory);
  }

  private async files(id: ModelId, create = false) {
    const files = modelFiles(id);
    if (create) await mkdir(this.directory, { recursive: true });
    const directory = await inspect(this.directory);
    if (directory && !directory.isDirectory())
      throw new Error("Invalid model directory");
    return files.map((model) => ({
      model,
      path: join(this.directory, model.name),
    }));
  }

  private async verify(model: ModelFile, path: string, signal?: AbortSignal) {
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

  async status(): Promise<PodcastModelStatus[]> {
    return Promise.all(
      Object.values(modelCatalog)
        .filter(({ id }) => supportsModel(process.platform, id))
        .map(async ({ id }) => {
          const files = await this.files(id);
          const checks = await Promise.all(
            files.map(({ model, path }) => this.verify(model, path)),
          );
          return {
            id,
            bytes: modelBytes(id),
            installed: checks.every(Boolean),
          };
        }),
    );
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

  async install(
    id: ModelId,
    signal: AbortSignal,
    progress: (received: number) => void,
  ): Promise<void> {
    signal.throwIfAborted();
    const files = await this.files(id, true);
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
    if (bavail * bsize < modelBytes(id) - completed)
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
      // Publish only after the full set verifies, ASR file last if replaced.
      for (const { partial, path } of staged.reverse())
        await rename(partial, path);
    } catch (error) {
      await Promise.all(
        staged.map(({ partial }) => rm(partial, { force: true })),
      );
      throw error;
    }
  }

  async remove(id: ModelId): Promise<void> {
    for (const { model, path } of await this.files(id)) {
      let retained = false;
      for (const other of Object.values(modelCatalog)) {
        if (
          other.id !== id &&
          supportsModel(process.platform, other.id) &&
          modelFiles(other.id).some((file) => file.name === model.name) &&
          (await inspect(join(this.directory, other.model.name)))?.isFile()
        ) {
          retained = true;
          break;
        }
      }
      if (retained) continue;
      await rm(path, { force: true });
      this.checked.delete(model.name);
    }
  }

  async verifiedModel(id: ModelId, signal: AbortSignal) {
    signal.throwIfAborted();
    const files = await this.files(id);
    for (const { model, path } of files) {
      if (!(await this.verify(model, path, signal)))
        throw new Error("Missing or invalid model");
    }
    signal.throwIfAborted();
    return {
      id,
      modelPath: files[0].path,
      dependencies: Object.fromEntries(
        Object.entries(modelCatalog[id].dependencies).map(([role, file]) => [
          role,
          join(this.directory, file.name),
        ]),
      ),
    };
  }
}
