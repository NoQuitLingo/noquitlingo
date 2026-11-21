const { withInfoPlist } = require("expo/config-plugins");

// Only Apple recognition is enabled. Do not add Android recognizer services,
// queries or permissions while Android continues to use backend dictation.
module.exports = function withIosDictation(config) {
  return withInfoPlist(config, (pluginConfig) => {
    pluginConfig.modResults.NSMicrophoneUsageDescription ??=
      "Allow LumoraLingo to use the microphone for voice input and practice.";
    pluginConfig.modResults.NSSpeechRecognitionUsageDescription =
      "LumoraLingo uses speech recognition to turn your voice into text in the dictionary. Apple may process your audio online.";
    return pluginConfig;
  });
};
