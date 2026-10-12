const { withGradleProperties, withInfoPlist } = require("@expo/config-plugins");
module.exports = (config) => {
  config = withInfoPlist(config, (config) => {
    config.modResults.LumoraLinkedDictionariesEnabled =
      config.extra?.linkedDictionariesEnabled !== false;
    return config;
  });
  return withGradleProperties(config, (config) => {
    const enabled = config.extra?.linkedDictionariesEnabled !== false;
    config.modResults = config.modResults.filter(
      (item) =>
        !(item.type === "property" && item.key === "lumoraLinkedDictionaries"),
    );
    config.modResults.push({
      type: "property",
      key: "lumoraLinkedDictionaries",
      value: enabled ? "true" : "false",
    });
    return config;
  });
};
