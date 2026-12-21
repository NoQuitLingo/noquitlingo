const path = require("node:path");
const limitMetroCacheStore = require("./scripts/metro-cache-store.cjs");

const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");
const {
  withStorybook,
} = require("@storybook/react-native/metro/withStorybook");

// Regenerate for every Metro start/export, including EAS and native release bundles.
require("./scripts/build-nano-english-worklet.cjs")();
require("./scripts/prepare-native-pdf-reader.cjs");
const config = getDefaultConfig(__dirname);
// The portable English frontend is a bundled compressed data asset, not JS.
config.resolver.assetExts = [...new Set([...config.resolver.assetExts, "bin"])];
config.cacheStores = config.cacheStores.map((store) =>
  limitMetroCacheStore(store),
);
const mobileRoot = path.resolve(__dirname);
const workspaceAppsRoot = path.resolve(__dirname, "..");
const workspaceNodeModules = path.resolve(__dirname, "../..", "node_modules");

// Expo discovers every workspace app and the hoisted dependency tree by
// default. Mobile Fast Refresh only needs this app and workspace package
// sources. Keep root node_modules in resolver.nodeModulesPaths, but do not hand
// its tens of thousands of directories to Metro's per-directory Windows
// fallback watcher: that exhausts libuv handles and crashes cache/bundling with
// EMFILE. Dependency installs already require a Metro restart.
config.watchFolders = config.watchFolders.filter((folder) => {
  const resolvedFolder = path.resolve(folder);
  const isWorkspaceApp = path.dirname(resolvedFolder) === workspaceAppsRoot;
  return (
    resolvedFolder !== workspaceNodeModules &&
    (!isWorkspaceApp || resolvedFolder === mobileRoot)
  );
});

const defaultBlockList = Array.isArray(config.resolver.blockList)
  ? config.resolver.blockList
  : [config.resolver.blockList].filter(Boolean);
config.resolver.blockList = [
  ...defaultBlockList,
  /(?:^|[\\/])(?:test-results|playwright-report)(?:[\\/]|$)/,
];

const nativeWindConfig = withNativeWind(config, { input: "./global.css" });
const storybookEnabled = process.env.STORYBOOK_ENABLED === "true";

module.exports = withStorybook(nativeWindConfig, {
  enabled: storybookEnabled,
});
