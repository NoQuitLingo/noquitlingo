import {
  NANO_ARTIFACTS,
  NANO_ENGLISH_FRONTEND,
} from "@noquitlingo/shared/speech/nano/catalog";

// Must match the exact onnxruntime-web 1.24.3 binary imported by the worker.
export const NANO_WASM_INTEGRITY = {
  bytes: 12_361_745,
  sha256: "be0e129949062ad50290ef94683fac8be5bb6156f709e030b7a5f1661a2f6c17",
} as const;
export const NANO_WEB_PREPARATION_BYTES =
  Object.values(NANO_ARTIFACTS).reduce((sum, asset) => sum + asset.bytes, 0) +
  NANO_ENGLISH_FRONTEND.bytes +
  NANO_WASM_INTEGRITY.bytes;
