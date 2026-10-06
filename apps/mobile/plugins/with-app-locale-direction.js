const {
  AndroidConfig,
  withAndroidManifest,
  withInfoPlist,
  withStringsXml,
} = require("expo/config-plugins");

// Expo Localization's OnCreate applies these static flags on every React runtime
// (including cold starts), replacing the direction chosen in Preferences. Keep
// native RTL capability separate from ownership of the persisted RN flags.
function withAppLocaleDirection(config) {
  config = withInfoPlist(config, (pluginConfig) => {
    delete pluginConfig.modResults.ExpoLocalization_supportsRTL;
    delete pluginConfig.modResults.ExpoLocalization_forcesRTL;
    return pluginConfig;
  });

  config = withStringsXml(config, (pluginConfig) => {
    pluginConfig.modResults = AndroidConfig.Strings.setStringItem(
      ["ExpoLocalization_supportsRTL", "ExpoLocalization_forcesRTL"].map(
        (name) => ({
          $: { name, translatable: "false" },
          _: "unset",
        }),
      ),
      pluginConfig.modResults,
    );
    return pluginConfig;
  });

  return withAndroidManifest(config, (pluginConfig) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(
      pluginConfig.modResults,
    );
    application.$["android:supportsRtl"] = "true";
    return pluginConfig;
  });
}

module.exports = withAppLocaleDirection;
