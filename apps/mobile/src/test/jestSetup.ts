import { createI18nRuntime } from "@noquitlingo/i18n";
import { installDefaultReactI18nRuntime } from "@noquitlingo/i18n/react";
import React from "react";

const defaultTestI18nRuntime = createI18nRuntime({ locale: "en-US" });

beforeAll(async () => {
  installDefaultReactI18nRuntime(await defaultTestI18nRuntime);
});

beforeEach(async () => {
  await (await defaultTestI18nRuntime).changeLocale("en-US");
});

jest.mock("react-native-worklets", () => {
  const id = <T>(value: T) => value;
  const noop = () => undefined;
  const immediate = <T>(callback: () => T) => callback();
  const runtimeKind = { ReactNative: 1 };

  return {
    __esModule: true,
    RuntimeKind: runtimeKind,
    WorkletsModule: {},
    callMicrotasks: noop,
    createSerializable: id,
    createSynchronizable: id,
    createWorkletRuntime: () => noop,
    executeOnUIRuntimeSync: id,
    getRuntimeKind: () => runtimeKind.ReactNative,
    getStaticFeatureFlag: () => false,
    isSerializableRef: () => true,
    isShareableRef: () => true,
    isSynchronizable: () => false,
    isWorkletFunction: () => false,
    makeShareable: id,
    makeShareableCloneOnUIRecursive: id,
    makeShareableCloneRecursive: id,
    runOnJS: id,
    runOnRuntime: id,
    runOnUI: id,
    runOnUIAsync: (callback: () => unknown) => () =>
      Promise.resolve(callback()),
    runOnUISync: immediate,
    scheduleOnRN: (
      callback: (...args: unknown[]) => unknown,
      ...args: unknown[]
    ) => callback(...args),
    scheduleOnRuntime: immediate,
    scheduleOnUI: (callback: () => unknown) => callback(),
    serializableMappingCache: new Map(),
    setDynamicFeatureFlag: noop,
    shareableMappingCache: new Map(),
    unstable_eventLoopTask: () => noop,
  };
});
// Keep the upstream-mock entry point complete too: component suites spread
// it when overriding timing, so they must retain the same supported hooks.
jest.mock("react-native-reanimated/mock", () => {
  const reanimatedMock = jest.requireActual("react-native-reanimated/mock");
  const { useRef } = require("react");
  return {
    ...reanimatedMock,
    Easing: {
      ...reanimatedMock.Easing,
      bezierFn: jest.requireActual("react-native-reanimated/src/Easing").Easing
        .bezierFn,
    },
    // The upstream mock omits these native hooks.
    useFrameCallback: () =>
      useRef({ setActive: () => undefined, isActive: false, callbackId: 0 })
        .current,
    useReducedMotion: () => false,
  };
});
jest.mock("react-native-reanimated", () => ({
  ...require("react-native-reanimated/mock"),
  isSharedValue: (value: unknown) =>
    Boolean(value && typeof value === "object" && "value" in value),
  isWorkletFunction: () => false,
}));

const mockLocalStorageData = new Map<string, string>();

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: {
    clear: () => mockLocalStorageData.clear(),
    getItem: (key: string) => mockLocalStorageData.get(key) ?? null,
    removeItem: (key: string) => {
      mockLocalStorageData.delete(key);
    },
    setItem: (key: string, value: string) => {
      mockLocalStorageData.set(key, value);
    },
  },
});

(globalThis as typeof globalThis & { React?: typeof React }).React = React;

jest.mock("expo-image", () => ({
  Image: "ExpoImage",
}));

jest.mock("expo-audio", () => ({
  createAudioPlayer: jest.fn(() => ({
    addListener: jest.fn(() => ({ remove: jest.fn() })),
    pause: jest.fn(),
    play: jest.fn(),
    remove: jest.fn(),
    replace: jest.fn(),
    seekTo: jest.fn(),
    setPlaybackRate: jest.fn(),
  })),
  requestRecordingPermissionsAsync: jest
    .fn()
    .mockResolvedValue({ granted: true }),
  setAudioModeAsync: jest.fn().mockResolvedValue(undefined),
  useAudioStream: jest.fn(() => ({
    stream: {
      start: jest.fn().mockResolvedValue(undefined),
      stop: jest.fn(),
    },
  })),
  useAudioPlayer: jest.fn(() => null),
  useAudioPlayerStatus: jest.fn(() => ({ isLoaded: false, playing: false })),
}));

// Native capture is unavailable in ordinary component suites. Dictation hook
// tests supply their own event-driven recognizer mock to exercise capture.
jest.mock("expo-speech-recognition", () => ({
  ExpoSpeechRecognitionModule: {
    isRecognitionAvailable: jest.fn(() => false),
    getSupportedLocales: jest.fn(async () => ({
      locales: [],
      installedLocales: [],
    })),
  },
}));

jest.mock("lucide-react-native", () => ({
  AlertTriangle: () => null,
  Check: () => null,
  Info: () => null,
  ArrowLeft: () => null,
  ArrowRight: () => null,
  ChevronDown: () => null,
  ChevronLeft: () => null,
  ChevronRight: () => null,
  ChevronUp: () => null,
  Compass: () => null,
  Database: () => null,
  Download: () => null,
  ListMusic: () => null,
  ListPlus: () => null,
  LogOut: () => null,
  MoreHorizontal: () => null,
  Plus: () => null,
  RefreshCw: () => null,
  Trash2: () => null,
  X: () => null,
}));
