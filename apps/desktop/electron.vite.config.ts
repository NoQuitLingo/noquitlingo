import { defineConfig } from "electron-vite";

export default defineConfig({
  main: {
    define: {
      __NOQUITLINGO_OFFICIAL_UPDATES__: JSON.stringify(
        process.env.NOQUITLINGO_OFFICIAL_UPDATES === "true",
      ),
    },
    build: {
      outDir: "out/main",
      externalizeDeps: {
        exclude: [
          "@noquitlingo/api",
          "@noquitlingo/i18n",
          "@noquitlingo/shared",
          "@noquitlingo/language-core",
        ],
      },
      rollupOptions: {
        input: {
          index: "src/main/index.ts",
          i18n: "src/main/i18n.ts",
          desktopSettings: "src/main/desktopSettings.ts",
          localDictionaryCatalog: "src/main/localDictionaries/catalog.ts",
          localDictionaryRuntime: "src/main/localDictionaries/runtime.ts",
          localDictionaryPresentation:
            "src/main/localDictionaries/presentation.ts",
          localDictionaryPolicy:
            "../../packages/shared/src/localDictionaries/presentation/index.ts",
          desktopProfileStore: "src/main/desktopProfileStore.ts",
          localRecoveryCommand: "src/main/localRecoveryCommand.ts",
          localRecoveryController: "src/main/localRecoveryController.ts",
          ownedProcess: "src/main/ownedProcess.ts",
          localDataStore: "src/main/localDataStore.ts",
          localDataIpc: "src/main/localDataIpc.ts",
          clientCacheStore: "src/main/clientCacheStore.ts",
          clientCacheIpc: "src/main/clientCacheIpc.ts",
          mediaCacheFiles: "src/main/mediaCacheFiles.ts",
          mediaCacheStore: "src/main/mediaCacheStore.ts",
          mediaCacheIpc: "src/main/mediaCacheIpc.ts",
          mediaCacheProtocol: "src/main/mediaCacheProtocol.ts",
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
    plugins: [
      {
        name: "context-inspector-dev-hmr",
        apply: "serve",
        transformIndexHtml(html, { path, server }) {
          const address = server?.resolvedUrls?.local[0];
          if (path !== "/context-inspector/index.html" || !address) return;
          // Allow only this dev server's HMR socket. Built pages stay offline.
          const socket = new URL(address.replace(/^http/, "ws"));
          return html.replace(
            "connect-src 'none'",
            `connect-src ${socket.origin}`,
          );
        },
      },
    ],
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
