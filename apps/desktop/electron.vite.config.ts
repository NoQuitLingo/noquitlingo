import { defineConfig } from "electron-vite";

export default defineConfig({
  main: {
    build: {
      outDir: "out/main",
      externalizeDeps: {
        exclude: ["@lumoralingo/i18n", "@lumoralingo/shared"],
      },
      rollupOptions: {
        input: {
          index: "src/main/index.ts",
          i18n: "src/main/i18n.ts",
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
        input: {
          index: "src/preload/index.ts",
          contextInspector: "src/preload/contextInspector.ts",
        },
        output: {
          format: "cjs",
          entryFileNames: "[name].js",
        },
      },
    },
  },
  renderer: {
    build: {
      outDir: "out/renderer",
      rollupOptions: {
        input: {
          index: "src/renderer/index.html",
          contextInspector: "src/renderer/context-inspector/index.html",
        },
      },
    },
  },
});
