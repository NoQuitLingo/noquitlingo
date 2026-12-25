const { withAppBuildGradle } = require("expo/config-plugins");

const GENERATED_BLOCK_START =
  "// @generated begin noquitlingo-windows-cxx-staging - expo prebuild (DO NOT MODIFY)";
const GENERATED_BLOCK_END = "// @generated end noquitlingo-windows-cxx-staging";

const WINDOWS_CXX_STAGING_BLOCK = `${GENERATED_BLOCK_START}
// Keep Ninja object paths below the legacy Windows MAX_PATH boundary. React
// Native codegen target names can otherwise overflow it in long worktrees.
def noQuitLingoWindowsHost = System.getProperty("os.name")
    .toLowerCase(java.util.Locale.ROOT)
    .contains("windows")

if (noQuitLingoWindowsHost) {
    def noQuitLingoCheckoutKey = Integer.toUnsignedString(
        rootDir.canonicalPath.toLowerCase(java.util.Locale.ROOT).hashCode(),
        16
    )
    def noQuitLingoCxxStagingDirectory =
        findProperty("noquitlingo.android.cxxStagingDirectory") ?:
        System.getenv("NOQUITLINGO_ANDROID_CXX_STAGING_DIR") ?:
        new File(
            gradle.gradleUserHomeDir,
            "cxx/noquitlingo-\${noQuitLingoCheckoutKey}"
        ).absolutePath

    android {
        externalNativeBuild {
            cmake {
                buildStagingDirectory = file(noQuitLingoCxxStagingDirectory)
            }
        }
    }
}
${GENERATED_BLOCK_END}`;

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function patchAppBuildGradle(contents) {
  const newline = contents.includes("\r\n") ? "\r\n" : "\n";
  const generatedBlockPattern = new RegExp(
    `${escapeRegExp(GENERATED_BLOCK_START)}[\\s\\S]*?${escapeRegExp(GENERATED_BLOCK_END)}(?:\\r?\\n)?`,
    "g",
  );
  const contentsWithoutGeneratedBlock = contents
    .replace(generatedBlockPattern, "")
    .trimEnd();
  const generatedBlock = WINDOWS_CXX_STAGING_BLOCK.replaceAll("\n", newline);

  return `${contentsWithoutGeneratedBlock}${newline}${newline}${generatedBlock}${newline}`;
}

function withWindowsCxxStaging(config) {
  return withAppBuildGradle(config, (pluginConfig) => {
    if (pluginConfig.modResults.language !== "groovy") {
      throw new Error(
        "The Windows CMake staging plugin requires a Groovy app/build.gradle.",
      );
    }

    pluginConfig.modResults.contents = patchAppBuildGradle(
      pluginConfig.modResults.contents,
    );
    return pluginConfig;
  });
}

module.exports = withWindowsCxxStaging;
module.exports.patchAppBuildGradle = patchAppBuildGradle;
module.exports.WINDOWS_CXX_STAGING_BLOCK = WINDOWS_CXX_STAGING_BLOCK;
