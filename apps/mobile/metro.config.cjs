const { getDefaultConfig } = require("expo/metro-config");
const { withNativeWind } = require("nativewind/metro");
const { withStorybook } = require("@storybook/react-native/metro/withStorybook");

const config = getDefaultConfig(__dirname);
const nativeWindConfig = withNativeWind(config, { input: "./global.css" });
const storybookEnabled = process.env.STORYBOOK_ENABLED === "true";

module.exports = withStorybook(nativeWindConfig, {
  enabled: storybookEnabled,
});
