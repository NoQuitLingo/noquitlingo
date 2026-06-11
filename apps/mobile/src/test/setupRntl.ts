import Module from "node:module";
import React from "react";
import { afterEach } from "vitest";

import {
  createReactNativeMock,
  createSafeAreaContextMock,
} from "./reactNativeTestingMocks";
import * as expoModuleMock from "./expoModuleMock";
import * as expoCryptoMock from "./expoCryptoMock";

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
const globalWithPatch = globalThis as typeof globalThis & {
  __DEV__?: boolean;
  [patchKey]?: true;
};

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

    return originalLoad.apply(this, [request, parent, isMain]);
  };

  globalWithPatch[patchKey] = true;
}

afterEach(async () => {
  const { cleanup } = await import("@testing-library/react-native/pure");
  cleanup();
});
