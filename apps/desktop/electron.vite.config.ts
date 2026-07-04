import { defineConfig } from "electron-vite";

export default defineConfig({
  main: {
    build: {
      outDir: "out/main",
      rollupOptions: {
        input: {
          index: "src/main/index.ts",
          desktopSettings: "src/main/desktopSettings.ts",
          desktopProfileStore: "src/main/desktopProfileStore.ts",
          managedBackendEnv: "src/main/managedBackendEnv.ts",
          managedDictionaryEnv: "src/main/managedDictionaryEnv.ts",
        },
      },
    },
  },
  preload: {
    build: {
      outDir: "out/preload",
      rollupOptions: {
        output: {
          format: "cjs",
          entryFileNames: "index.js",
        },
      },
    },
  },
  renderer: {
    build: {
      outDir: "out/renderer",
    },
  },
});
