const fs = require("node:fs/promises");
const path = require("node:path");
const {
  AndroidConfig,
  CodeGenerator,
  withAppBuildGradle,
  withDangerousMod,
  withGradleProperties,
} = require("expo/config-plugins");

const GRADLE_PROPERTIES = {
  // R8 exhausts the Expo template's 2 GiB heap and 512 MiB metaspace.
  "org.gradle.jvmargs": "-Xmx4096m -XX:MaxMetaspaceSize=1024m",
  "android.enableBundleCompression": "true",
  "android.enableMinifyInReleaseBuilds": "true",
  "android.enableShrinkResourcesInReleaseBuilds": "true",
};

// Expo Camera still references these compile-only types when scanning is off.
// Keep R8 diagnostics enabled for everything else.
const SCANNER_RULES = `-dontwarn com.google.mlkit.vision.barcode.BarcodeScan*
-dontwarn com.google.mlkit.vision.barcode.common.Barcode*
-dontwarn com.google.mlkit.vision.codescanner.GmsBarcodeScan*
-dontwarn com.google.mlkit.vision.common.InputImage`;

module.exports = function withAndroidReleaseOptimizations(config) {
  config = withGradleProperties(config, (mod) => {
    for (const [key, value] of Object.entries(GRADLE_PROPERTIES)) {
      AndroidConfig.BuildProperties.updateAndroidBuildProperty(
        mod.modResults,
        key,
        value,
      );
    }
    return mod;
  });

  // Keep Play bundles and previews unchanged, even if the generated project
  // is reused. The direct profile supplies the same ABI list to RN and Rust.
  config = withAppBuildGradle(config, (mod) => {
    mod.modResults.contents = CodeGenerator.mergeContents({
      src: mod.modResults.contents,
      tag: "noquitlingo-direct-apk-splits",
      anchor: /^android\s*\{/,
      offset: 1,
      comment: "//",
      newSrc: `    if (providers.environmentVariable('EAS_BUILD_PROFILE').orNull == 'github-release') {
        splits {
            abi {
                enable true
                reset()
                include(*project.property('reactNativeArchitectures').toString().split(','))
                universalApk false
            }
        }
    }`,
    }).contents;
    return mod;
  });

  const scannerDisabled = config.plugins?.some(
    (entry) =>
      Array.isArray(entry) &&
      entry[0] === "expo-camera" &&
      entry[1]?.barcodeScannerEnabled === false,
  );
  return withDangerousMod(config, [
    "android",
    async (mod) => {
      const file = path.join(
        mod.modRequest.platformProjectRoot,
        "app",
        "proguard-rules.pro",
      );
      const src = await fs.readFile(file, "utf8");
      const tag = "noquitlingo-disabled-barcode-scanner";
      const { contents } = scannerDisabled
        ? CodeGenerator.mergeContents({
            src,
            tag,
            newSrc: SCANNER_RULES,
            anchor: /^/,
            offset: 0,
            comment: "#",
          })
        : CodeGenerator.removeContents({ src, tag });
      if (contents !== src) await fs.writeFile(file, contents);
      return mod;
    },
  ]);
};
