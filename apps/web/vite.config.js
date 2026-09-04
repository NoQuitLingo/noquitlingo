import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import basicSsl from "@vitejs/plugin-basic-ssl";
import { VitePWA } from "vite-plugin-pwa";
import { tokens } from "@lumoralingo/ui-tokens/generated/ts";

function resolveTokenColor(tokenPath) {
  const token = tokens.find((entry) => entry.path.join(".") === tokenPath);
  if (!token || typeof token.resolvedValue !== "string") {
    throw new Error(`Missing generated color token: ${tokenPath}`);
  }
  return token.resolvedValue;
}

const pwaThemeColor = resolveTokenColor("color.action.primary.bg");
const pwaBackgroundColor = resolveTokenColor("color.surface.canvas");

const RTL_PWA_LOCALES = new Set(["ar-SA"]);

const localizedPwaManifests = {
  "en-US": {
    description:
      "English learning with reading, listening, speaking, and vocabulary practice",
  },
  "zh-CN": {
    description: "集阅读、听力、口语与词汇练习于一体的英语学习平台",
  },
  "zh-TW": {
    description: "結合閱讀、聽力、口說與詞彙練習的英語學習平台",
  },
  "ja-JP": {
    description:
      "リーディング、リスニング、スピーキング、語彙練習をひとつにした英語学習プラットフォーム",
  },
  "ko-KR": {
    description:
      "읽기, 듣기, 말하기, 어휘 연습을 한곳에서 제공하는 영어 학습 플랫폼",
  },
  "es-419": {
    description:
      "Aprende inglés con lectura, comprensión auditiva, expresión oral y práctica de vocabulario",
  },
  "pt-BR": {
    description:
      "Aprenda inglês com leitura, compreensão auditiva, conversação e prática de vocabulário",
  },
  "fr-FR": {
    description:
      "Apprenez l’anglais par la lecture, l’écoute, l’expression orale et le vocabulaire",
  },
  "de-DE": {
    description:
      "Englisch lernen mit Lese-, Hör-, Sprech- und Wortschatzübungen",
  },
  "ru-RU": {
    description:
      "Изучение английского с чтением, аудированием, разговорной практикой и лексикой",
  },
  "ar-SA": {
    description:
      "تعلّم الإنجليزية من خلال القراءة والاستماع والمحادثة وتدريب المفردات",
  },
  "hi-IN": {
    description:
      "पढ़ने, सुनने, बोलने और शब्दावली अभ्यास के साथ अंग्रेज़ी सीखें",
  },
  "id-ID": {
    description:
      "Belajar bahasa Inggris dengan latihan membaca, menyimak, berbicara, dan kosakata",
  },
  "vi-VN": {
    description: "Học tiếng Anh qua đọc, nghe, nói và luyện từ vựng",
  },
  "th-TH": {
    description: "เรียนภาษาอังกฤษด้วยการอ่าน การฟัง การพูด และการฝึกคำศัพท์",
  },
};

function buildLocalizedPwaManifest(locale) {
  return {
    name: "LumoraLingo",
    short_name: "LumoraLingo",
    description: localizedPwaManifests[locale].description,
    lang: locale,
    dir: RTL_PWA_LOCALES.has(locale) ? "rtl" : "ltr",
    theme_color: pwaThemeColor,
    background_color: pwaBackgroundColor,
    display: "standalone",
    icons: [
      {
        src: "/lumoralingo-icon-bubble.svg",
        sizes: "any",
        type: "image/svg+xml",
      },
      {
        src: "/lumoralingo-icon-bubble.svg",
        sizes: "any",
        type: "image/svg+xml",
        purpose: "any maskable",
      },
    ],
  };
}

function localizedPwaManifestPlugin() {
  const sourceByPath = new Map(
    Object.keys(localizedPwaManifests).map((locale) => [
      `/manifest.${locale}.webmanifest`,
      `${JSON.stringify(buildLocalizedPwaManifest(locale), null, 2)}\n`,
    ]),
  );

  return {
    name: "lumoralingo-localized-pwa-manifests",
    configureServer(server) {
      server.middlewares.use((request, response, next) => {
        const pathname = new URL(request.url || "/", "http://lumoralingo.local")
          .pathname;
        const source = sourceByPath.get(pathname);
        if (!source) return next();
        response.statusCode = 200;
        response.setHeader(
          "Content-Type",
          "application/manifest+json; charset=utf-8",
        );
        response.end(source);
      });
    },
    generateBundle() {
      for (const [filePath, source] of sourceByPath) {
        this.emitFile({
          type: "asset",
          fileName: filePath.slice(1),
          source,
        });
      }
    },
  };
}

const isPackageModule = (moduleId, packageName) =>
  moduleId.includes(`/node_modules/${packageName}/`);

function resolveManualChunk(moduleId) {
  const normalizedId = moduleId.replaceAll("\\", "/");
  if (!normalizedId.includes("/node_modules/")) return undefined;

  if (
    [
      "react",
      "react-dom",
      "react-router",
      "react-router-dom",
      "scheduler",
    ].some((packageName) => isPackageModule(normalizedId, packageName))
  ) {
    return "react-vendor";
  }

  if (
    ["chart.js", "react-chartjs-2"].some((packageName) =>
      isPackageModule(normalizedId, packageName),
    )
  ) {
    return "chart-vendor";
  }

  if (isPackageModule(normalizedId, "lucide-react")) return "ui-vendor";
  if (isPackageModule(normalizedId, "react-markdown")) return "markdown-vendor";
  return undefined;
}

// https://vitejs.dev/config/
const plugins = [react(), localizedPwaManifestPlugin()];
// Only enable SSL if explicitly requested via HTTPS=true
// Default is HTTP
const useHttps = process.env.HTTPS === "true";
const isStorybook =
  process.env.STORYBOOK === "true" ||
  process.argv.some((arg) => arg.includes("storybook"));
if (useHttps) {
  plugins.push(basicSsl());
}

// Add PWA plugin for offline podcast playback
if (!isStorybook) {
  plugins.push(
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["lumoralingo-icon-bubble.svg"],
      manifest: {
        name: "LumoraLingo",
        short_name: "LumoraLingo",
        description:
          "English learning with reading, listening, speaking, and vocabulary practice",
        theme_color: pwaThemeColor,
        background_color: pwaBackgroundColor,
        display: "standalone",
        icons: [
          {
            src: "/lumoralingo-icon-bubble.svg",
            sizes: "any",
            type: "image/svg+xml",
          },
          {
            src: "/lumoralingo-icon-bubble.svg",
            sizes: "any",
            type: "image/svg+xml",
            purpose: "any maskable",
          },
        ],
      },
      workbox: {
        // The offline-first app bundles every authored locale catalog.
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,

        // Allow offline navigation (SPA fallback)
        navigateFallback: "/index.html",
        navigateFallbackDenylist: [/^\/api/, /^\/dict/, /^\/ws/],

        // Cache API responses
        runtimeCaching: [
          {
            // Cache podcast episode audio files (mp3, m4a, ogg)
            urlPattern: ({ request, url }) =>
              request.destination === "audio" ||
              url.pathname.startsWith("/api/podcast/episode/") ||
              /\.(mp3|m4a|ogg|wav)$/i.test(url.pathname),
            handler: "CacheFirst",
            options: {
              cacheName: "podcast-audio-cache",
              expiration: {
                maxEntries: 50, // Limit max cached episodes
                maxAgeSeconds: 30 * 24 * 60 * 60, // 30 days
              },
              cacheableResponse: {
                statuses: [200, 206], // Only cache transparent responses (NOT opaque status 0)
              },
              rangeRequests: true, // CRITICAL: Enable Range Request support for seeking
            },
          },
          {
            // Cache API responses (feeds, episodes list)
            urlPattern: /\/api\/podcast\/(feeds|feed\/\d+|recently-played)/,
            handler: "StaleWhileRevalidate",
            options: {
              cacheName: "podcast-api-cache",
              expiration: {
                maxEntries: 100,
                maxAgeSeconds: 24 * 60 * 60, // 1 day
              },
            },
          },
          {
            // Cache podcast images
            urlPattern: /\.(jpg|jpeg|png|gif|webp)$/i,
            handler: "CacheFirst",
            options: {
              cacheName: "images-cache",
              expiration: {
                maxEntries: 200,
                maxAgeSeconds: 7 * 24 * 60 * 60, // 7 days
              },
            },
          },
        ],
      },
    }),
  );
}

// Backend target protocol should match frontend mode usually,
// or default to HTTP if not specified.
// However, if we run frontend in HTTPS, we likely want backend in HTTPS too.
// Let's default target to http, but allow override or switch based on usage.
// Actually, for simplicity, let's assume if frontend is HTTPS, backend is also HTTPS.
const targetProtocol = useHttps ? "https" : "http";
const targetBase =
  process.env.VITE_API_TARGET || `${targetProtocol}://127.0.0.1:8000`;

export default defineConfig({
  plugins: plugins,
  server: {
    host: true, // Listen on all addresses (0.0.0.0)
    https: useHttps, // Enable/Disable HTTPS server
    proxy: {
      "/api": {
        target: targetBase,
        changeOrigin: true,
        secure: false,
        ws: true,
      },
      "/dict": {
        target: targetBase,
        changeOrigin: true,
        secure: false,
      },
      "/aui/stream": {
        target: targetBase,
        changeOrigin: true,
        secure: false,
      },
      "/aui/render": {
        target: targetBase,
        changeOrigin: true,
        secure: false,
      },
      "/ws": {
        target: targetBase.replace("http", "ws"),
        ws: true,
        changeOrigin: true,
        secure: false,
      },
    },
  },
  worker: {
    format: "es",
  },
  build: {
    chunkSizeWarningLimit: 1000,
    rollupOptions: {
      output: {
        manualChunks: resolveManualChunk,
      },
    },
  },
});
