import Module from "node:module";
import React from "react";
import { afterEach } from "vitest";

import {
  createReactNativeMock,
  createSafeAreaContextMock,
} from "./reactNativeTestingMocks";

type CommonJsModuleLoader = (
  request: string,
  parent: unknown,
  isMain: boolean,
) => unknown;

type ModuleWithLoader = typeof Module & {
  _load: CommonJsModuleLoader;
};

const patchKey = Symbol.for("lumoralingo.mobile.rntlModuleLoaderPatch");
const globalWithPatch = globalThis as typeof globalThis & {
  [patchKey]?: true;
};

if (!globalWithPatch[patchKey]) {
  const reactNativeMock = createReactNativeMock(React);
  const safeAreaContextMock = createSafeAreaContextMock(React);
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

    return originalLoad.apply(this, [request, parent, isMain]);
  };

  globalWithPatch[patchKey] = true;
}

afterEach(async () => {
  const { cleanup } = await import("@testing-library/react-native/pure");
  cleanup();
});
