import { AppState, NativeModules } from "react-native";
import { createAudioPlayer, type AudioPlayer } from "expo-audio";
import { Asset } from "expo-asset";
import { CryptoDigestAlgorithm, digest } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { bytesToHex } from "@noble/hashes/utils.js";
import {
  NANO_ARTIFACTS,
  NANO_LANGUAGE,
  NANO_ENGLISH_FRONTEND,
  type NanoArtifactId,
  type NanoModelId,
  type NanoVoiceId,
} from "@lumoralingo/shared/speech/nano/catalog";
import {
  NanoPreparationController,
  createNanoProgressTracker,
  withNanoDownloadFallback,
  type NanoPreparationPhase,
} from "@lumoralingo/shared/speech/nano/preparation";
import type {
  NanoSpeechEngine,
  NanoRuntime,
  NanoInferenceSession,
  NanoTensor,
} from "@lumoralingo/shared/speech/nano";

const artifactIds = Object.keys(NANO_ARTIFACTS) as NanoArtifactId[];
const sessions = new Map<NanoModelId, Promise<NanoInferenceSession>>();
let sharedModule: Promise<
  typeof import("@lumoralingo/shared/speech/nano")
> | null = null;
const shared = () =>
  (sharedModule ??= import("@lumoralingo/shared/speech/nano"));
let engineJob: Promise<NanoSpeechEngine> | null = null;
let readerWarmupAttempted = false;
let temporaryId = 0;
let modelDirectory: Directory | null = null;
let preparedFrontendUri: string | null = null;

function removeFile(file: File | null): void {
  try {
    if (file?.exists) file.delete();
  } catch {
    /* Best-effort private asset/temp cleanup. */
  }
}
function getModelDirectory(): Directory {
  if (modelDirectory) return modelDirectory;
  const directory = new Directory(Paths.document, "speech-models", "nano");
  directory.create({ idempotent: true, intermediates: true });
  for (const entry of directory.list()) {
    if (
      entry instanceof File &&
      entry.name.startsWith("kitten-nano-") &&
      entry.name.endsWith(".partial")
    )
      removeFile(entry);
  }
  return (modelDirectory = directory);
}

async function readVerifiedNanoFile(
  file: File,
  expected: { readonly bytes: number; readonly sha256: string },
) {
  const bytes = await file.bytes();
  // Native SHA-256 avoids blocking Hermes in each megabyte of the model.
  // Keep both the pinned length and digest checks on every verification path.
  if (
    bytes.byteLength !== expected.bytes ||
    bytesToHex(
      new Uint8Array(await digest(CryptoDigestAlgorithm.SHA256, bytes)),
    ) !== expected.sha256
  )
    throw new Error("Local speech asset verification failed");
  return bytes;
}

async function prepareArtifact(
  id: NanoArtifactId,
  progress: (bytes: number, phase: NanoPreparationPhase) => void,
): Promise<void> {
  const meta = NANO_ARTIFACTS[id];
  const directory = getModelDirectory();
  const target = new File(directory, meta.filename);
  if (target.exists) {
    try {
      await readVerifiedNanoFile(target, meta);
      progress(meta.bytes, "checking");
      return;
    } catch {
      removeFile(target);
    }
  }
  const legacy = new File(Paths.cache, meta.filename);
  if (legacy.exists) {
    try {
      await readVerifiedNanoFile(legacy, meta);
      legacy.move(target);
      progress(meta.bytes, "checking");
      return;
    } catch {
      removeFile(legacy);
    }
  }
  const partial = await withNanoDownloadFallback(meta.url, async (url) => {
    const file = new File(
      directory,
      `${meta.filename}.${Date.now()}-${temporaryId++}.partial`,
    );
    try {
      progress(0, "downloading");
      await File.downloadFileAsync(url, file, {
        onProgress: ({ bytesWritten }) => progress(bytesWritten, "downloading"),
      });
      progress(meta.bytes, "verifying");
      await readVerifiedNanoFile(file, meta);
      return file;
    } catch (error) {
      removeFile(file);
      throw error;
    }
  });
  try {
    partial.move(target);
    progress(meta.bytes, "verifying");
  } catch (error) {
    removeFile(partial);
    throw error;
  }
}

export const nativeNanoPreparation = new NanoPreparationController(
  artifactIds.reduce((total, id) => total + NANO_ARTIFACTS[id].bytes, 0),
  async (report) => {
    // Bundled English data is not another user-managed model download.
    const asset = Asset.fromModule(
      require("../../../../packages/shared/src/speech/nano/assets/english-frontend.bin"),
    );
    if (asset.localUri && !new File(asset.localUri).exists) {
      asset.downloaded = false;
      asset.localUri = null;
    }
    await asset.downloadAsync();
    if (!asset.localUri) throw new Error("Local English data is unavailable");
    try {
      await readVerifiedNanoFile(
        new File(asset.localUri),
        NANO_ENGLISH_FRONTEND,
      );
    } catch {
      // Retire only our cached copy, never a bundled app resource. Retry can
      // materialize/download the public asset again instead of reusing corruption.
      if (asset.localUri.startsWith(Paths.cache.uri))
        removeFile(new File(asset.localUri));
      asset.downloaded = false;
      asset.localUri = null;
      throw new Error("Local English data verification failed");
    }
    preparedFrontendUri = asset.localUri;
    const progress = createNanoProgressTracker(
      artifactIds.map((id) => ({ id, bytes: NANO_ARTIFACTS[id].bytes })),
      report,
    );
    for (const id of artifactIds)
      await prepareArtifact(id, (bytes, phase) => progress(id, bytes, phase));
    return { persistent: true };
  },
);

/** Reading and playback can use prepared assets, but must never start hidden downloads. */
async function requirePreparedArtifact(id: NanoArtifactId): Promise<File> {
  if (nativeNanoPreparation.getStatus() !== "ready")
    throw new Error("Local pronunciation is not prepared");
  const file = new File(getModelDirectory(), NANO_ARTIFACTS[id].filename);
  try {
    if (!file.exists) throw new Error("Local speech asset is unavailable");
    await readVerifiedNanoFile(file, NANO_ARTIFACTS[id]);
    return file;
  } catch {
    nativeNanoPreparation.invalidate();
    throw new Error("Local speech asset is unavailable");
  }
}

const runtime: NanoRuntime = {
  async loadEnglish() {
    if (!preparedFrontendUri || nativeNanoPreparation.getStatus() !== "ready")
      throw new Error("Local English data is not prepared");
    let bytes: Uint8Array;
    try {
      bytes = await readVerifiedNanoFile(
        new File(preparedFrontendUri),
        NANO_ENGLISH_FRONTEND,
      );
    } catch {
      nativeNanoPreparation.invalidate();
      throw new Error("Local English data is unavailable");
    }
    const { openNativeNanoEnglish } = await import("./nativeNanoEnglish");
    return openNativeNanoEnglish(bytes);
  },
  async loadVoices() {
    return (await requirePreparedArtifact("voices")).bytes();
  },
  loadSession(id) {
    const existing = sessions.get(id);
    if (existing) return existing;
    const work = (async () => {
      // ORT calls install() at module evaluation. Metro treats a missing native
      // binding there as fatal, even when the caller catches the import promise.
      if (
        !("OrtApi" in globalThis) &&
        typeof NativeModules.Onnxruntime?.install !== "function"
      )
        throw new Error("Local pronunciation runtime is unavailable");
      const [ort, file] = await Promise.all([
        import("onnxruntime-react-native"),
        requirePreparedArtifact(id),
      ]);
      const session = await ort.InferenceSession.create(
        decodeURIComponent(file.uri.replace(/^file:\/\//, "")),
        {
          executionProviders: ["cpu"],
          graphOptimizationLevel: "all",
          intraOpNumThreads: id === "acoustic" ? 4 : 1,
        },
      );
      return {
        async run(feeds: Record<string, NanoTensor>) {
          const tensors = Object.fromEntries(
            Object.entries(feeds).map(([key, value]) => [
              key,
              value.type === "int64"
                ? new ort.Tensor("int64", value.data as BigInt64Array, [
                    ...value.dims,
                  ])
                : new ort.Tensor("float32", value.data as Float32Array, [
                    ...value.dims,
                  ]),
            ]),
          );
          const output = await session.run(tensors);
          return Object.fromEntries(
            Object.entries(output).map(([key, value]) => {
              if (value.type !== "int64" && value.type !== "float32")
                throw new Error("Unexpected local speech tensor");
              return [
                key,
                { type: value.type, data: value.data, dims: value.dims },
              ];
            }),
          ) as Record<string, NanoTensor>;
        },
      };
    })().catch((error) => {
      sessions.delete(id);
      throw error;
    });
    sessions.set(id, work);
    return work;
  },
};

/** Only speculate on the acoustic model. The English worker starts on demand,
 * not while someone is entering a chapter just to read. */
export function warmNativeNanoSpeech(): void {
  if (
    AppState.currentState !== "active" ||
    nativeNanoPreparation.getStatus() !== "ready" ||
    readerWarmupAttempted
  )
    return;
  // Scroll and chapter changes must not keep retrying a broken native runtime.
  readerWarmupAttempted = true;
  // Playback joins this promise; loadSession evicts it on failure.
  void runtime.loadSession("acoustic").catch(() => undefined);
}

export function getNativeNanoEngine(): Promise<NanoSpeechEngine> {
  if (nativeNanoPreparation.getStatus() !== "ready")
    return Promise.reject(new Error("Local pronunciation is not prepared"));
  engineJob ??= shared()
    .then(({ NanoSpeechEngine }) => new NanoSpeechEngine(runtime))
    .catch((error) => {
      engineJob = null;
      throw error;
    });
  return engineJob;
}

/** A single utterance's resources. The hook owns the shared short-audio lease. */
export class NanoPlaybackSession {
  constructor(
    private readonly learningLanguage: string | null = NANO_LANGUAGE,
  ) {}
  private generation = 0;
  private controller: AbortController | null = null;
  private sound: AudioPlayer | null = null;
  private file: File | null = null;
  private subscription: { remove(): void } | null = null;

  async play(
    text: string,
    voice: NanoVoiceId,
    onEnded?: (error?: Error) => void,
  ): Promise<void> {
    this.stop();
    if (this.learningLanguage !== NANO_LANGUAGE)
      throw new Error("Unsupported Nano language");
    const epoch = this.generation;
    const controller = new AbortController();
    this.controller = controller;
    const current = () =>
      this.generation === epoch && !controller.signal.aborted;
    try {
      const result = await (
        await getNativeNanoEngine()
      ).synthesize(text, voice, controller.signal);
      if (!current()) return;
      const file = new File(
        Paths.cache,
        `nano-speech-${Date.now()}-${temporaryId++}.wav`,
      );
      this.file = file;
      file.write(result.wav);
      const sound = createAudioPlayer(
        { uri: file.uri },
        { updateInterval: 100 },
      );
      this.sound = sound;
      await new Promise<void>((resolve, reject) => {
        let started = false;
        const clearPending = () => {
          clearTimeout(timeout);
          controller.signal.removeEventListener("abort", cancelled);
        };
        const cancelled = () => {
          clearPending();
          const error = new Error("Local pronunciation was cancelled");
          error.name = "AbortError";
          reject(error);
        };
        const complete = (error?: Error) => {
          if (!current()) return;
          clearPending();
          if (!started) {
            if (error) reject(error);
            else resolve();
          }
          this.stop();
          onEnded?.(error);
        };
        const timeout = setTimeout(
          () => complete(new Error("Local audio playback did not start")),
          15_000,
        );
        controller.signal.addEventListener("abort", cancelled, { once: true });
        this.subscription = sound.addListener(
          "playbackStatusUpdate",
          (status) => {
            if (!current()) return;
            if (status.error) {
              complete(new Error("Local audio playback failed"));
              return;
            }
            if (status.playing && !started) {
              started = true;
              clearPending();
              resolve();
            }
            if (status.didJustFinish) complete();
          },
        );
        try {
          sound.play();
        } catch (error) {
          clearPending();
          reject(error);
        }
      });
    } catch (error) {
      if (current()) this.stop();
      throw error;
    }
  }

  stop(): void {
    this.generation += 1;
    this.controller?.abort();
    this.controller = null;
    try {
      this.subscription?.remove();
    } catch {
      /* Already released. */
    }
    this.subscription = null;
    const sound = this.sound;
    this.sound = null;
    try {
      sound?.pause();
      sound?.remove();
    } catch {
      /* The player may already be released. */
    }
    removeFile(this.file);
    this.file = null;
  }
}
