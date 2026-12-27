const { withGradleProperties, withInfoPlist } = require("@expo/config-plugins");
module.exports = (config) => {
  config = withInfoPlist(config, (config) => {
    config.modResults.NoQuitLingoLinkedDictionariesEnabled =
      config.extra?.linkedDictionariesEnabled !== false;
    return config;
  });
  return withGradleProperties(config, (config) => {
    const enabled = config.extra?.linkedDictionariesEnabled !== false;
    config.modResults = config.modResults.filter(
      (item) =>
        !(
          item.type === "property" &&
          item.key === "noQuitLingoLinkedDictionaries"
        ),
    );
    config.modResults.push({
      type: "property",
      key: "noQuitLingoLinkedDictionaries",
      value: enabled ? "true" : "false",
    });
    return config;
  });
};
