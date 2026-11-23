const { withInfoPlist } = require("expo/config-plugins");
const englishUsage = require("../locales/en.json").ios;

// Only Apple recognition is enabled. Do not add Android recognizer services,
// queries or permissions while Android continues to use backend dictation.
module.exports = function withIosDictation(config) {
  return withInfoPlist(config, (pluginConfig) => {
    pluginConfig.modResults.NSMicrophoneUsageDescription =
      englishUsage.NSMicrophoneUsageDescription;
    pluginConfig.modResults.NSSpeechRecognitionUsageDescription =
      englishUsage.NSSpeechRecognitionUsageDescription;
    return pluginConfig;
  });
};
