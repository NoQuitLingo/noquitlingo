import { AppState } from "react-native";
import { afterEach, expect, it, vi } from "vitest";
import type { NanoRuntime } from "@lumoralingo/shared/speech/nano";
import {
  getNativeNanoEngine,
  nativeNanoPreparation,
  warmNativeNanoSpeech,
} from "./NanoSpeechService";

const native = vi.hoisted(() => ({
  createSession: vi.fn(),
  run: vi.fn(),
  createPlayer: vi.fn(),
  download: vi.fn(),
}));
vi.mock("onnxruntime-react-native", () => ({
  InferenceSession: { create: native.createSession },
}));
vi.mock("expo-audio", () => ({ createAudioPlayer: native.createPlayer }));
vi.mock("expo-asset", () => ({ Asset: {} }));
// A tiny, already-verified private file stands in for the device's acoustic model.
vi.mock("@lumoralingo/shared/speech/nano/catalog", () => ({
  NANO_ARTIFACTS: {
    acoustic: { filename: "acoustic.onnx", bytes: 1, sha256: "00".repeat(32) },
  },
}));
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digest: async () => new ArrayBuffer(32),
}));
vi.mock("expo-file-system", () => ({
  Directory: class {
    create() {}
    list() {
      return [];
    }
  },
  File: class {
    constructor(_: unknown, name: string) {
      this.uri = "file:///local/" + name;
    }
    uri: string;
    exists = true;
    async bytes() {
      return Uint8Array.of(1);
    }
    static downloadFileAsync = native.download;
  },
  Paths: { document: "file:///local" },
}));
// Exercise the native adapter, not the English frontend, ORT kernels or audio device.
vi.mock("@lumoralingo/shared/speech/nano", () => ({
  NanoSpeechEngine: class {
    constructor(private runtime: NanoRuntime) {}
    async synthesize() {
      return (await this.runtime.loadSession("acoustic")).run({});
    }
  },
}));

afterEach(() => vi.restoreAllMocks());

it("warms only ready, foreground speech and shares the native session with playback", async () => {
  const status = vi
    .spyOn(nativeNanoPreparation, "getStatus")
    .mockReturnValue("idle");
  const opening = Promise.withResolvers<{ run: typeof native.run }>();
  native.createSession.mockReturnValue(opening.promise);
  native.run.mockResolvedValue({});
  AppState.currentState = "active";
  warmNativeNanoSpeech();
  AppState.currentState = "background";
  status.mockReturnValue("ready");
  warmNativeNanoSpeech();
  await vi.dynamicImportSettled();
  expect(native.createSession).not.toHaveBeenCalled();

  AppState.currentState = "active";
  warmNativeNanoSpeech();
  await vi.waitFor(() => expect(native.createSession).toHaveBeenCalledOnce());
  expect(native.createSession.mock.calls[0][0]).toBe("/local/acoustic.onnx");
  expect(native.run).not.toHaveBeenCalled();
  expect(native.createPlayer).not.toHaveBeenCalled();
  expect(native.download).not.toHaveBeenCalled();

  const engine = await getNativeNanoEngine();
  const firstWord = engine.synthesize("water");
  opening.resolve({ run: native.run });
  await firstWord;
  warmNativeNanoSpeech(); // another chapter, same process
  await engine.synthesize("take care");
  expect(native.createSession).toHaveBeenCalledOnce();
  expect(native.run).toHaveBeenCalledTimes(2);
});
