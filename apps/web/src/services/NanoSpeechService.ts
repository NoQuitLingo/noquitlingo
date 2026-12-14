import {
  NANO_LANGUAGE,
  type NanoVoiceId,
} from "@lumoralingo/shared/speech/nano/catalog";
import {
  NanoPreparationController,
  type NanoPreparationProgress,
} from "@lumoralingo/shared/speech/nano/preparation";
import { NANO_WEB_PREPARATION_BYTES } from "./nanoSpeechAssets";
import type {
  NanoSpeechRequest,
  NanoSpeechResponse,
} from "./nanoSpeechProtocol";

let worker: Worker | null = null;
let nextId = 0;
let readerWarmupAttempted = false;
const pending = new Map<
  number,
  {
    resolve(wav: ArrayBuffer): void;
    reject(error: Error): void;
    detach(): void;
  }
>();
const preparationRequests = new Map<
  number,
  {
    resolve(result: { persistent: boolean }): void;
    reject(error: Error): void;
    progress: NanoPreparationProgress;
  }
>();
function abortError(): Error {
  const error = new Error("Local pronunciation was cancelled");
  error.name = "AbortError";
  return error;
}
function resetWorker(): void {
  worker?.terminate();
  worker = null;
  if (!webNanoPreparation.getSnapshot().persistent)
    webNanoPreparation.invalidate();
  for (const entry of pending.values()) {
    entry.detach();
    entry.reject(new Error("Local speech worker failed"));
  }
  pending.clear();
  for (const entry of preparationRequests.values())
    entry.reject(new Error("Local speech preparation failed"));
  preparationRequests.clear();
}
function getWorker(): Worker {
  if (worker) return worker;
  const current = new Worker(
    new URL("./nanoSpeech.worker.ts", import.meta.url),
    { type: "module" },
  );
  worker = current;
  current.addEventListener(
    "message",
    ({ data }: MessageEvent<NanoSpeechResponse>) => {
      if (current !== worker) return;
      if (data.type === "progress") {
        preparationRequests
          .get(data.id)
          ?.progress(data.completedBytes, data.phase);
        return;
      }
      if (data.type === "prepared" || data.type === "preparation-error") {
        const entry = preparationRequests.get(data.id);
        preparationRequests.delete(data.id);
        if (data.type === "prepared")
          entry?.resolve({ persistent: data.persistent });
        else entry?.reject(new Error("Local speech preparation failed"));
        return;
      }
      if (data.type === "warmup-error") {
        if (data.assetUnavailable) webNanoPreparation.invalidate();
        // WASM can remember a failed bootstrap. Let playback retry with a
        // fresh worker, but never discard an active request or session-only files.
        if (
          !pending.size &&
          !preparationRequests.size &&
          webNanoPreparation.getSnapshot().persistent
        )
          resetWorker();
        return;
      }
      if (data.type === "error") {
        if (data.assetUnavailable) webNanoPreparation.invalidate();
        // A cancelled/replaced utterance must not reset a newer request.
        if (data.fatal && !data.aborted && pending.has(data.id)) {
          resetWorker();
          return;
        }
      }
      const entry = pending.get(data.id);
      if (!entry) return;
      pending.delete(data.id);
      entry.detach();
      if (data.type === "result") entry.resolve(data.wav);
      else
        entry.reject(
          data.aborted ? abortError() : new Error("Local pronunciation failed"),
        );
    },
  );
  const failed = () => {
    if (current === worker) resetWorker();
  };
  current.addEventListener("error", failed);
  current.addEventListener("messageerror", failed);
  return current;
}
export const webNanoPreparation = new NanoPreparationController(
  NANO_WEB_PREPARATION_BYTES,
  (progress) =>
    new Promise((resolve, reject) => {
      const current = getWorker();
      const id = ++nextId;
      preparationRequests.set(id, { resolve, reject, progress });
      try {
        current.postMessage({
          type: "prepare",
          id,
        } satisfies NanoSpeechRequest);
      } catch (error) {
        preparationRequests.delete(id);
        reject(error);
      }
    }),
);
/** Fire-and-forget: no word, audio context or playback owner is needed to warm the worker. */
export function warmWebNanoSpeech(): void {
  if (
    document.hidden ||
    webNanoPreparation.getStatus() !== "ready" ||
    readerWarmupAttempted
  )
    return;
  readerWarmupAttempted = true;
  try {
    getWorker().postMessage({ type: "warmup" } satisfies NanoSpeechRequest);
  } catch {
    // Don't retry speculative work on every chapter. Playback can still retry.
  }
}
function synthesize(
  text: string,
  voice: NanoVoiceId,
  signal: AbortSignal,
  learningLanguage: string,
): Promise<ArrayBuffer> {
  if (signal.aborted) return Promise.reject(abortError());
  if (webNanoPreparation.getStatus() !== "ready")
    return Promise.reject(new Error("Local pronunciation is not prepared"));
  const current = getWorker();
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const cancel = () => {
      pending.delete(id);
      current.postMessage({ type: "cancel", id } satisfies NanoSpeechRequest);
      reject(abortError());
    };
    pending.set(id, {
      resolve,
      reject,
      detach: () => signal.removeEventListener("abort", cancel),
    });
    signal.addEventListener("abort", cancel, { once: true });
    try {
      current.postMessage({
        type: "synthesize",
        learningLanguage,
        id,
        text,
        voice,
      } satisfies NanoSpeechRequest);
    } catch (error) {
      pending.delete(id);
      signal.removeEventListener("abort", cancel);
      reject(error);
    }
  });
}
let audioContext: AudioContext | null = null;
function getAudioContext(): AudioContext {
  if (!audioContext || audioContext.state === "closed") {
    const AudioContextClass =
      window.AudioContext ??
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioContextClass)
      throw new Error("Local audio playback is unavailable");
    audioContext = new AudioContextClass();
  }
  return audioContext;
}

/** Per-utterance playback; the large model worker and unlocked context are app-wide. */
export class NanoPlaybackSession {
  constructor(
    private readonly learningLanguage: string | null = NANO_LANGUAGE,
  ) {}
  private epoch = 0;
  private controller: AbortController | null = null;
  private node: AudioBufferSourceNode | null = null;
  private context: AudioContext | null = null;
  private unlockError: unknown;

  /** Call synchronously in the initiating click, before inference or lease awaits. */
  unlock(): void {
    try {
      this.context = getAudioContext();
      void this.context.resume().catch(() => undefined);
    } catch (error) {
      this.unlockError = error;
    }
  }
  async play(
    text: string,
    voice: NanoVoiceId,
    onEnded: () => void,
  ): Promise<void> {
    this.stop();
    if (this.learningLanguage !== NANO_LANGUAGE)
      throw new Error("Unsupported Nano language");
    const epoch = this.epoch;
    if (this.unlockError) throw this.unlockError;
    if (!this.context) this.unlock();
    if (!this.context) throw new Error("Local audio playback is unavailable");
    const context = this.context;
    const controller = new AbortController();
    this.controller = controller;
    const current = () => this.epoch === epoch && !controller.signal.aborted;
    try {
      const wav = await synthesize(
        text,
        voice,
        controller.signal,
        this.learningLanguage,
      );
      if (!current()) throw abortError();
      const buffer = await context.decodeAudioData(wav);
      if (!current()) throw abortError();
      if (context.state !== "running")
        throw new Error("Audio playback requires a user gesture");
      const node = context.createBufferSource();
      node.buffer = buffer;
      node.connect(context.destination);
      node.onended = () => {
        if (current()) {
          this.stop();
          onEnded();
        }
      };
      this.node = node;
      node.start();
    } catch (error) {
      if (current()) this.stop();
      throw error;
    }
  }
  stop(): void {
    this.epoch += 1;
    this.controller?.abort();
    this.controller = null;
    const node = this.node;
    this.node = null;
    if (node) {
      node.onended = null;
      try {
        node.stop();
      } finally {
        node.disconnect();
      }
    }
    // Never close the shared context here: a newer owner may already be using it.
  }
}
