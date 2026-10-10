import { availableParallelism } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));
const resolveFromRoot = (...segments: string[]) =>
  path.resolve(rootDir, ...segments);

export default defineConfig({
  esbuild: {
    jsx: "automatic",
  },
  resolve: {
    alias: [
      {
        find: /^react-native$/,
        replacement: resolveFromRoot("src/test/reactNativeModuleMock.tsx"),
      },
      {
        find: /^react-native-safe-area-context$/,
        replacement: resolveFromRoot(
          "src/test/reactNativeSafeAreaContextMock.tsx",
        ),
      },
      {
        find: /^react-native-gesture-handler$/,
        replacement: resolveFromRoot(
          "src/test/reactNativeGestureHandlerMock.tsx",
        ),
      },
      {
        find: /^react-native-reanimated$/,
        replacement: resolveFromRoot("src/test/reactNativeReanimatedMock.tsx"),
      },
      {
        find: /^react-native-svg$/,
        replacement: resolveFromRoot("src/test/reactNativeSvgMock.tsx"),
      },
      {
        find: /^react-native-worklets$/,
        replacement: resolveFromRoot("src/test/reactNativeWorkletsMock.ts"),
      },
      {
        find: /^react-native-mmkv$/,
        replacement: resolveFromRoot("src/test/reactNativeMMKVMock.ts"),
      },
      {
        find: /^expo-image$/,
        replacement: resolveFromRoot("src/test/expoImageMock.tsx"),
      },
      {
        find: /^expo-file-system$/,
        replacement: resolveFromRoot("src/test/expoFileSystemMock.ts"),
      },
      {
        find: /^expo$/,
        replacement: resolveFromRoot("src/test/expoModuleMock.ts"),
      },
      {
        find: /^expo-modules-core$/,
        replacement: resolveFromRoot("src/test/expoModuleMock.ts"),
      },
      {
        find: /^expo-crypto$/,
        replacement: resolveFromRoot("src/test/expoCryptoMock.ts"),
      },
      {
        find: /^expo-constants$/,
        replacement: resolveFromRoot("src/test/expoConstantsMock.ts"),
      },
    ],
  },
  test: {
    pool: "threads",
    // Bound native-component transform pressure without relaxing deadlines.
    maxWorkers: Math.min(4, Math.max(1, availableParallelism() - 1)),
    include: configDefaults.include.flatMap((pattern) => [
      `src/${pattern}`,
      `scripts/${pattern}`,
    ]),
    exclude: [
      ...configDefaults.exclude,
      "**/*.jest.test.ts",
      "**/*.jest.test.tsx",
    ],
    setupFiles: ["./src/test/setupRntl.ts"],
    server: {
      deps: {
        // Transform Lucide's ESM imports so SVG resolves through the native host alias.
        inline: ["@testing-library/react-native", "lucide-react-native"],
      },
    },
  },
});
