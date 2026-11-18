const { withMainApplication } = require("expo/config-plugins");

// Expo's React Native package list can omit ORT even when its JNI library is
// built. Keep this guard on clean prebuilds; do not register a second instance
// if a future autolinking release already includes it.
module.exports = function withNanoSpeech(config) {
  return withMainApplication(config, (result) => {
    const source = result.modResults.contents;
    if (
      /add\((?:ai\.onnxruntime\.reactnative\.)?OnnxruntimePackage\(/.test(
        source,
      )
    )
      return result;
    if (result.modResults.language !== "kt")
      throw new Error(
        "Nano speech expects the Expo Kotlin MainApplication template",
      );
    const anchor = /PackageList\(this\)\.packages\.apply\s*\{/;
    if (!anchor.test(source))
      throw new Error(
        "Nano speech could not locate the React Native package list",
      );
    result.modResults.contents = source.replace(
      anchor,
      (match) => `${match}
              if (none { it.javaClass.name == "ai.onnxruntime.reactnative.OnnxruntimePackage" }) {
                add(ai.onnxruntime.reactnative.OnnxruntimePackage())
              }`,
    );
    return result;
  });
};
