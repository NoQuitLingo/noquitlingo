import wasmUrl from "onnxruntime-web/ort-wasm-simd-threaded.wasm?url";
import frontendUrl from "../../../../packages/shared/src/speech/nano/assets/english-frontend.bin?url";
import { verifyNanoArtifact } from "@noquitlingo/shared/speech/nano/integrity";
import {
  createNanoProgressTracker,
  withNanoDownloadFallback,
  type NanoPreparationProgress,
} from "@noquitlingo/shared/speech/nano/preparation";
import {
  NANO_ARTIFACTS,
  NANO_LANGUAGE,
  NANO_ENGLISH_FRONTEND,
  type NanoModelId,
} from "@noquitlingo/shared/speech/nano/catalog";
import type {
  NanoRuntime,
  NanoTensor,
  NanoInferenceSession,
  NanoSpeechEngine,
} from "@noquitlingo/shared/speech/nano";
import { NANO_WASM_INTEGRITY } from "./nanoSpeechAssets";
import type {
  NanoSpeechRequest,
  NanoSpeechResponse,
} from "./nanoSpeechProtocol";

const CACHE_NAME = "noquitlingo-nano-speech-v1";
const resources = [
  ...Object.entries(NANO_ARTIFACTS).map(([id, asset]) => ({ id, ...asset })),
  { id: "frontend", url: frontendUrl, ...NANO_ENGLISH_FRONTEND },
  { id: "wasm", url: wasmUrl, ...NANO_WASM_INTEGRITY },
];
type Resource = {
  readonly url: string;
  readonly bytes: number;
  readonly sha256: string;
};
// Only verified public bytes that could not be persisted are retained here.
// No text or generated audio is cached. UI explicitly labels session-only readiness.
const sessionAssets = new Map<string, Uint8Array<ArrayBuffer>>();
let assetsUnavailable = false;

async function openCache(): Promise<Cache | null> {
  try {
    return await caches.open(CACHE_NAME);
  } catch {
    return null;
  }
}
async function readCached(
  asset: Resource,
): Promise<{ data: Uint8Array<ArrayBuffer>; persistent: boolean } | null> {
  const memory = sessionAssets.get(asset.url);
  if (memory) return { data: memory, persistent: false };
  const cache = await openCache();
  const response = await cache?.match(asset.url).catch(() => undefined);
  if (!response) return null;
  try {
    const data = new Uint8Array(await response.arrayBuffer());
    verifyNanoArtifact(asset, data);
    return { data, persistent: true };
  } catch {
    await cache?.delete(asset.url).catch(() => false);
    return null;
  }
}
async function downloadAsset(
  asset: Resource,
  progress: (bytes: number) => void,
): Promise<Uint8Array<ArrayBuffer>> {
  const response = await fetch(asset.url, {
    credentials: "omit",
    referrerPolicy: "no-referrer",
  });
  if (!response.ok) throw new Error("Local speech asset download failed");
  const reader = response.body?.getReader();
  if (!reader) {
    const data = new Uint8Array(await response.arrayBuffer());
    progress(data.byteLength);
    return data;
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > asset.bytes)
        throw new Error("Local speech asset size is invalid");
      chunks.push(value);
      progress(size);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  } finally {
    reader.releaseLock();
  }
  const data = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return data;
}
async function prepareAssets(
  report: NanoPreparationProgress,
): Promise<{ persistent: boolean }> {
  const progress = createNanoProgressTracker(
    resources.map((asset) => ({ id: asset.id, bytes: asset.bytes })),
    report,
  );
  let persistent = true;
  for (const asset of resources) {
    const cached = await readCached(asset);
    if (cached) {
      persistent &&= cached.persistent;
      progress(asset.id, asset.bytes, "checking");
      continue;
    }
    const data = await withNanoDownloadFallback(asset.url, async (url) => {
      progress(asset.id, 0, "downloading");
      const bytes = await downloadAsset({ ...asset, url }, (completed) =>
        progress(asset.id, completed, "downloading"),
      );
      progress(asset.id, asset.bytes, "verifying");
      verifyNanoArtifact(asset, bytes);
      return bytes;
    });
    const cache = await openCache();
    let stored = false;
    try {
      if (cache) {
        await cache.put(
          asset.url,
          new Response(data, {
            headers: { "Content-Type": "application/octet-stream" },
          }),
        );
        stored = true;
      }
    } catch {
      /* Still support local synthesis for this session if browser storage is unavailable. */
    }
    if (!stored) {
      sessionAssets.set(asset.url, data);
      persistent = false;
    }
    progress(asset.id, asset.bytes, "verifying");
  }
  assetsUnavailable = false;
  return { persistent };
}
async function requireAsset(asset: Resource): Promise<Uint8Array<ArrayBuffer>> {
  const cached = await readCached(asset);
  if (cached) return cached.data;
  assetsUnavailable = true;
  throw new Error("Local speech asset is not prepared");
}

// File preparation above never imports the NLP engine, instantiates WASM, or loads ONNX sessions.
let ortJob: Promise<typeof import("onnxruntime-web/wasm")> | null = null;
function getOrt(): Promise<typeof import("onnxruntime-web/wasm")> {
  ortJob ??= Promise.all([
    import("onnxruntime-web/wasm"),
    requireAsset({ url: wasmUrl, ...NANO_WASM_INTEGRITY }),
  ])
    .then(([ort, binary]) => {
      // /wasm embeds the matching JS factory. No dynamic .mjs/Blob/CSP relaxation.
      ort.env.wasm.numThreads = 1;
      ort.env.wasm.proxy = false;
      ort.env.wasm.wasmBinary = binary;
      return ort;
    })
    .catch((error) => {
      ortJob = null;
      throw error;
    });
  return ortJob;
}
const sessions = new Map<NanoModelId, Promise<NanoInferenceSession>>();
const runtime: NanoRuntime = {
  async loadEnglish() {
    const [{ NanoEnglishLexicon }, bytes] = await Promise.all([
      import("@noquitlingo/shared/speech/nano/english-lexicon"),
      requireAsset({ url: frontendUrl, ...NANO_ENGLISH_FRONTEND }),
    ]);
    return new NanoEnglishLexicon(bytes);
  },
  loadVoices: () => requireAsset(NANO_ARTIFACTS.voices),
  loadSession(id) {
    const existing = sessions.get(id);
    if (existing) return existing;
    const job = (async () => {
      const [ort, bytes] = await Promise.all([
        getOrt(),
        requireAsset(NANO_ARTIFACTS[id]),
      ]);
      const session = await ort.InferenceSession.create(bytes, {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      });
      return {
        async run(feeds: Record<string, NanoTensor>) {
          const input = Object.fromEntries(
            Object.entries(feeds).map(([name, tensor]) => [
              name,
              tensor.type === "int64"
                ? new ort.Tensor("int64", tensor.data as BigInt64Array, [
                    ...tensor.dims,
                  ])
                : new ort.Tensor("float32", tensor.data as Float32Array, [
                    ...tensor.dims,
                  ]),
            ]),
          );
          const output = await session.run(input);
          await new Promise<void>((resolve) => setTimeout(resolve, 0));
          return Object.fromEntries(
            Object.entries(output).map(([name, tensor]) => {
              if (tensor.type !== "float32" && tensor.type !== "int64")
                throw new Error("Unexpected local speech tensor");
              return [
                name,
                { type: tensor.type, data: tensor.data, dims: tensor.dims },
              ];
            }),
          ) as Record<string, NanoTensor>;
        },
      };
    })().catch((error) => {
      sessions.delete(id);
      throw error;
    });
    sessions.set(id, job);
    return job;
  },
};
let engineJob: Promise<NanoSpeechEngine> | null = null;
// A tap during reader warm-up joins this same initialization.
const getPreparedEngine = () =>
  (engineJob ??= import("@noquitlingo/shared/speech/nano")
    .then(async ({ NanoSpeechEngine }) => {
      const engine = new NanoSpeechEngine(runtime);
      await engine.prepare();
      return engine;
    })
    .catch((error) => {
      engineJob = null;
      throw error;
    }));
const scope = self as unknown as {
  addEventListener(
    type: "message",
    listener: (event: MessageEvent<NanoSpeechRequest>) => void,
  ): void;
  postMessage(message: NanoSpeechResponse, transfer?: Transferable[]): void;
};
const controllers = new Map<number, AbortController>();
scope.addEventListener("message", ({ data }) => {
  if (data.type === "cancel") {
    controllers.get(data.id)?.abort();
    return;
  }
  if (data.type === "prepare") {
    void prepareAssets((completedBytes, phase) =>
      scope.postMessage({
        type: "progress",
        id: data.id,
        completedBytes,
        phase,
      }),
    )
      .then(({ persistent }) =>
        scope.postMessage({ type: "prepared", id: data.id, persistent }),
      )
      .catch(() =>
        scope.postMessage({ type: "preparation-error", id: data.id }),
      );
    return;
  }
  if (data.type === "warmup") {
    void getPreparedEngine().catch(() =>
      scope.postMessage({
        type: "warmup-error",
        assetUnavailable: assetsUnavailable,
      }),
    );
    return;
  }
  const controller = new AbortController();
  controllers.set(data.id, controller);
  void (async () => {
    try {
      if (data.learningLanguage !== NANO_LANGUAGE)
        throw new Error("Unsupported Nano language");
      const engine = await getPreparedEngine();
      const result = await engine.synthesize(
        data.text,
        data.voice,
        controller.signal,
      );
      if (controller.signal.aborted) return;
      const wav = result.wav.slice().buffer;
      scope.postMessage({ type: "result", id: data.id, wav }, [wav]);
    } catch (error) {
      scope.postMessage({
        type: "error",
        id: data.id,
        aborted:
          controller.signal.aborted ||
          (error instanceof Error && error.name === "AbortError"),
        fatal: engineJob === null, // bootstrap failed, not just this utterance
        assetUnavailable: assetsUnavailable,
      });
    } finally {
      controllers.delete(data.id);
    }
  })();
});
