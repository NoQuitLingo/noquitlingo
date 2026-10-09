const { withGradleProperties } = require("@expo/config-plugins");
module.exports = (config) =>
  withGradleProperties(config, (config) => {
    const enabled = config.extra?.linkedDictionaryAcceptance === true;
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
