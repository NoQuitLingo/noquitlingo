import type { NanoModelId } from "./catalog";
export { verifyNanoArtifact } from "./integrity";

export interface NanoTensor {
  type: "int64" | "float32";
  data: BigInt64Array | Float32Array;
  dims: readonly number[];
}
export interface NanoInferenceSession {
  run(feeds: Record<string, NanoTensor>): Promise<Record<string, NanoTensor>>;
}
/** Both passes use the same lexicon. Native schedules them on a dedicated worker;
 * the browser is already in its speech worker and can run them directly. */
export interface NanoEnglishPasses {
  missingWords(text: string): string[] | Promise<string[]>;
  finish(
    text: string,
    predictions: [string, string][],
  ): string[] | Promise<string[]>;
}

export interface NanoRuntime {
  loadSession(model: NanoModelId): Promise<NanoInferenceSession>;
  loadVoices(): Promise<Uint8Array>;
  loadEnglish(): Promise<NanoEnglishPasses>;
}
export function throwIfNanoAborted(signal?: AbortSignal): void {
  if (!signal?.aborted) return;
  const error = new Error("Pronunciation was cancelled");
  error.name = "AbortError";
  throw error;
}
export function int64Tensor(ids: readonly number[]): NanoTensor {
  return {
    type: "int64",
    data: BigInt64Array.from(ids, (id) => BigInt(id)),
    dims: [1, ids.length],
  };
}
