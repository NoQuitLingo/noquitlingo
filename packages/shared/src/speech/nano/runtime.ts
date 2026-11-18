import type { NanoModelId } from "./catalog";
export { verifyNanoArtifact } from "./integrity";

/** The only platform seam: file/cache/session loading. English and audio generation are shared. */
export interface NanoTensor {
  type: "int64" | "float32";
  data: BigInt64Array | Float32Array;
  dims: readonly number[];
}
export interface NanoInferenceSession {
  run(feeds: Record<string, NanoTensor>): Promise<Record<string, NanoTensor>>;
}
export interface NanoRuntime {
  loadSession(model: NanoModelId): Promise<NanoInferenceSession>;
  loadVoices(): Promise<Uint8Array>;
  loadFrontend(): Promise<Uint8Array>;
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
