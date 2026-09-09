import { createI18nRuntime } from "@lumoralingo/i18n";
import { installDefaultReactI18nRuntime } from "@lumoralingo/i18n/react";
import Module from "node:module";
import React from "react";
import { afterEach, beforeEach } from "vitest";

const defaultTestI18nRuntime = await createI18nRuntime({ locale: "en-US" });
installDefaultReactI18nRuntime(defaultTestI18nRuntime);

import {
  createReactNativeMock,
  createSafeAreaContextMock,
} from "./reactNativeTestingMocks";
import * as expoModuleMock from "./expoModuleMock";
import * as expoCryptoMock from "./expoCryptoMock";
import expoConstantsMock from "./expoConstantsMock";
import * as reactNativeMMKVMock from "./reactNativeMMKVMock";

type CommonJsModuleLoader = (
  request: string,
  parent: unknown,
  isMain: boolean,
) => unknown;

type ModuleWithLoader = typeof Module & {
  _load: CommonJsModuleLoader;
};

type ExpoImageMockProps = { children?: React.ReactNode } & Record<
  string,
  unknown
>;

const patchKey = Symbol.for("lumoralingo.mobile.rntlModuleLoaderPatch");
const consolePatchKey = Symbol.for("lumoralingo.mobile.rntlConsolePatch");
const globalWithPatch = globalThis as typeof globalThis & {
  __DEV__?: boolean;
  [patchKey]?: true;
  [consolePatchKey]?: true;
};

const ignoredConsoleLogPrefixes = [
  "[DownloadStore] Hydrated with",
  "[AudioService] Live CC using Media3 PCM tap",
  "[Platform] API base URL set to:",
  "[Platform] Using configured API URL:",
  "[Platform] Auto-detected host:",
  "[Platform] Using fallback URL:",
];
const ignoredConsoleInfoPrefixes = [
  "[AudioService] Starting Media3 podcast playback",
];
const ignoredConsoleWarnPrefixes = [
  "[AudioService] Initial playback timed out without confirmed audio",
  "[AudioService] Initial proxy playback did not confirm; retrying direct audio",
  "[AudioService] Media3 autoplay queue under-seeded",
  "[AudioService] Media3 queue append declined",
  "[AudioService] Rebuilding stale Media3 playback session on resume",
  "[AudioService] Resume probe timed out without confirmed playback - check network",
];
const ignoredConsoleErrorPrefixes = ["react-test-renderer is deprecated."];

const startsWithIgnoredPrefix = (value: unknown, prefixes: string[]) =>
  typeof value === "string" &&
  prefixes.some((prefix) => value.startsWith(prefix));

const shouldIgnoreConsoleLog = (args: unknown[]) =>
  startsWithIgnoredPrefix(args[0], ignoredConsoleLogPrefixes);

const shouldIgnoreConsoleInfo = (args: unknown[]) =>
  startsWithIgnoredPrefix(args[0], ignoredConsoleInfoPrefixes);

const shouldIgnoreConsoleWarn = (args: unknown[]) =>
  startsWithIgnoredPrefix(args[0], ignoredConsoleWarnPrefixes);

const shouldIgnoreConsoleError = (args: unknown[]) =>
  startsWithIgnoredPrefix(args[0], ignoredConsoleErrorPrefixes);

const createMemoryLocalStorage = () => {
  const storage = new Map<string, string>();
  return {
    clear: () => storage.clear(),
    getItem: (key: string) => storage.get(key) ?? null,
    removeItem: (key: string) => {
      storage.delete(key);
    },
    setItem: (key: string, value: string) => {
      storage.set(key, String(value));
    },
  };
};

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: createMemoryLocalStorage(),
});

globalWithPatch.__DEV__ ??= false;

if (!globalWithPatch[patchKey]) {
  const reactNativeMock = createReactNativeMock(React);
  const safeAreaContextMock = createSafeAreaContextMock(React);
  // expo-image pulls in react-native NativeEventEmitter + __DEV__ from the
  // native runtime at import time, neither of which exists in vitest. Stub it
  // out for any RNTL test that transitively imports a component using
  // expo-image (NavCards, SourceShelfGrid, podcast artwork, comic screens).
  const expoImageMock = {
    Image: React.forwardRef<unknown, ExpoImageMockProps>((props, ref) =>
      React.createElement(
        "ExpoImage",
        { ...props, ref },
        props.children as React.ReactNode,
      ),
    ),
  };
  const moduleWithLoader = Module as ModuleWithLoader;
  const originalLoad = moduleWithLoader._load;

  moduleWithLoader._load = function patchedRntlModuleLoad(
    this: unknown,
    request: string,
    parent: unknown,
    isMain: boolean,
  ) {
    if (request === "react-native") {
      return reactNativeMock;
    }
    if (request === "react-native-safe-area-context") {
      return safeAreaContextMock;
    }
    if (request === "expo-image") {
      return expoImageMock;
    }
    if (request === "expo") {
      return expoModuleMock;
    }
    if (request === "expo-crypto") {
      return expoCryptoMock;
    }
    if (request === "expo-constants") {
      return { default: expoConstantsMock, ...expoConstantsMock };
    }
    if (request === "react-native-mmkv") {
      return reactNativeMMKVMock;
    }

    return originalLoad.apply(this, [request, parent, isMain]);
  };

  globalWithPatch[patchKey] = true;
}

if (!globalWithPatch[consolePatchKey]) {
  const originalConsoleLog = console.log.bind(console);
  const originalConsoleInfo = console.info.bind(console);
  const originalConsoleWarn = console.warn.bind(console);
  const originalConsoleError = console.error.bind(console);
  console.log = (...args: unknown[]) => {
    if (shouldIgnoreConsoleLog(args)) return;
    originalConsoleLog(...args);
  };
  console.info = (...args: unknown[]) => {
    if (shouldIgnoreConsoleInfo(args)) return;
    originalConsoleInfo(...args);
  };
  console.warn = (...args: unknown[]) => {
    if (shouldIgnoreConsoleWarn(args)) return;
    originalConsoleWarn(...args);
  };
  console.error = (...args: unknown[]) => {
    if (shouldIgnoreConsoleError(args)) return;
    originalConsoleError(...args);
  };
  globalWithPatch[consolePatchKey] = true;
}

beforeEach(async () => {
  await defaultTestI18nRuntime.changeLocale("en-US");
});

afterEach(async () => {
  const { cleanupAsync } = await import("@testing-library/react-native/pure");
  await cleanupAsync();
});
