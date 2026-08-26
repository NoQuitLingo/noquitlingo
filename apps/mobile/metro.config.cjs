const path = require("node:path");

const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");
const {
  withStorybook,
} = require("@storybook/react-native/metro/withStorybook");

const config = getDefaultConfig(__dirname);
const mobileRoot = path.resolve(__dirname);
const workspaceAppsRoot = path.resolve(__dirname, "..");

// Expo discovers every workspace app by default. Mobile Fast Refresh only needs
// this app, workspace packages, and node_modules; watching sibling apps also
// exposes Metro's Windows fallback watcher to volatile Web/Playwright output.
config.watchFolders = config.watchFolders.filter((folder) => {
  const resolvedFolder = path.resolve(folder);
  const isWorkspaceApp = path.dirname(resolvedFolder) === workspaceAppsRoot;
  return !isWorkspaceApp || resolvedFolder === mobileRoot;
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
