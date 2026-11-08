const { withPodfile } = require("expo/config-plugins");

const marker =
  "  # Native tab icons: expose the SVG parser to the mixed Swift/ObjC pod.";
const declaration =
  "  pod 'RNSVG', :path => '../../../node_modules/react-native-svg', :modular_headers => true";

module.exports = function withNativeTabIcons(config) {
  return withPodfile(config, (result) => {
    const contents = result.modResults.contents;
    if (contents.includes(marker)) return result;
    if (/pod\s+['"]RNSVG['"]/.test(contents)) {
      throw new Error(
        "RNSVG is already declared; enable modular_headers on that declaration.",
      );
    }
    const anchor = "  use_expo_modules!";
    if (!contents.includes(anchor)) {
      throw new Error(
        "Cannot find the iOS target for native tab icon configuration.",
      );
    }
    result.modResults.contents = contents.replace(
      anchor,
      `${anchor}\n${marker}\n${declaration}`,
    );
    return result;
  });
};
