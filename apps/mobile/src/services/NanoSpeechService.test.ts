import { createRequire, Module } from "node:module";
import { AppState } from "react-native";
import { afterEach, expect, it, vi } from "vitest";
import type { NanoRuntime } from "@noquitlingo/shared/speech/nano";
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
  openEnglish: vi.fn(),
  englishUri: "file:///local/english.gz",
  englishBytes: Uint8Array.of(1),
}));
vi.mock("react-native", () => ({
  AppState: { currentState: "active" },
  NativeModules: { Onnxruntime: { install: vi.fn() } },
}));
vi.mock("onnxruntime-react-native", () => ({
  InferenceSession: { create: native.createSession },
}));
vi.mock("expo-audio", () => ({ createAudioPlayer: native.createPlayer }));
vi.mock("expo-asset", () => ({
  Asset: {
    fromModule: () => ({
      localUri: native.englishUri,
      downloadAsync: async () => {},
    }),
  },
}));
vi.mock("./nativeNanoEnglish", () => ({
  openNativeNanoEnglish: native.openEnglish,
}));
vi.mock("@noquitlingo/shared/speech/nano/catalog", () => {
  // Pinned SHA-256 of the single byte 0x01.
  const asset = {
    bytes: 1,
    sha256: "4bf5122f344554c53bde2ebb8cd2b7e3d1600ad631c385a5d7cce23c7785459a",
  };
  return {
    NANO_ARTIFACTS: { acoustic: { filename: "acoustic.onnx", ...asset } },
    NANO_ENGLISH_FRONTEND: asset,
  };
});
vi.mock("expo-crypto", () => ({
  CryptoDigestAlgorithm: { SHA256: "SHA-256" },
  digest: (algorithm: string, bytes: Uint8Array<ArrayBuffer>) =>
    crypto.subtle.digest(algorithm, bytes),
}));
vi.mock("expo-file-system", () => ({
  Directory: class {
    create() {}
    list() {
      return [];
    }
  },
  File: class {
    constructor(base: string, name?: string) {
      this.uri = name ? "file:///local/" + name : base;
    }
    uri: string;
    exists = true;
    async bytes() {
      return this.uri === native.englishUri
        ? native.englishBytes
        : Uint8Array.of(1);
    }
    static downloadFileAsync = native.download;
  },
  Paths: { document: "file:///local" },
}));
// Exercise the native adapter, not the English frontend, ORT kernels or audio device.
vi.mock("@noquitlingo/shared/speech/nano", () => ({
  NanoSpeechEngine: class {
    constructor(private runtime: NanoRuntime) {}
    prepare() {
      return this.runtime.loadEnglish();
    }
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
  expect(native.openEnglish).not.toHaveBeenCalled();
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

it("opens English only on demand, checks the bytes it hands off, and can retry after corruption", async () => {
  // Metro returns a numeric ID for the binary asset; Node has no such loader.
  const require = createRequire(import.meta.url);
  const path =
    require.resolve("../../../../packages/shared/src/speech/nano/assets/english-frontend.bin");
  const bundledAsset = new Module(path);
  bundledAsset.exports = 1;
  bundledAsset.loaded = true;
  require.cache[path] = bundledAsset;
  try {
    expect(await nativeNanoPreparation.ensure()).toBe(true);
    expect(native.openEnglish).not.toHaveBeenCalled();
    const engine = await getNativeNanoEngine();
    native.englishBytes = Uint8Array.of(2); // same size, wrong digest since preparation
    await expect(engine.prepare()).rejects.toThrow(
      "Local English data is unavailable",
    );
    expect(nativeNanoPreparation.getStatus()).toBe("error");
    expect(native.openEnglish).not.toHaveBeenCalled();

    native.englishBytes = Uint8Array.of(1);
    expect(await nativeNanoPreparation.retry()).toBe(true);
    await engine.prepare();
    expect(native.openEnglish).toHaveBeenCalledExactlyOnceWith(
      native.englishBytes,
    );
    expect(native.download).not.toHaveBeenCalled();
  } finally {
    delete require.cache[path];
  }
});
