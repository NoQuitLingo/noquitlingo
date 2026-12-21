const {
  IOSConfig,
  withAppDelegate,
  withInfoPlist,
} = require("expo/config-plugins");

// Expo 57 provides the scene delegate, but its generated template still starts
// React from AppDelegate. iOS 27 requires the scene to own the window instead.
module.exports = function withSceneLifecycle(config) {
  config = withInfoPlist(config, (mod) => {
    // Allow rotation on the outer display as well as resizing on the inner
    // display. Keep the shared portrait setting for Android.
    mod.modResults = IOSConfig.Orientation.setOrientation(
      { orientation: "default" },
      mod.modResults,
    );
    mod.modResults.UIApplicationSceneManifest = {
      UIApplicationSupportsMultipleScenes: false,
      UISceneConfigurations: {
        UIWindowSceneSessionRoleApplication: [
          {
            UISceneConfigurationName: "Default Configuration",
            UISceneDelegateClassName: "EXExpoAppSceneDelegate",
          },
        ],
      },
    };
    return mod;
  });

  return withAppDelegate(config, (mod) => {
    const source = mod.modResults.contents;
    if (source.includes("ExpoReactNativeFactoryProvider")) return mod;
    const legacyBootstrap = `#if os(iOS) || os(tvOS)
    window = UIWindow(frame: UIScreen.main.bounds)
    factory.startReactNative(
      withModuleName: "main",
      in: window,
      launchOptions: launchOptions)
#endif`;
    const declaration = "class AppDelegate: ExpoAppDelegate {";
    if (!source.includes(declaration) || !source.includes(legacyBootstrap)) {
      throw new Error(
        "LumoraLingo: review scene lifecycle for the new Expo AppDelegate template",
      );
    }
    mod.modResults.contents = source
      .replace(
        declaration,
        "class AppDelegate: ExpoAppDelegate, ExpoReactNativeFactoryProvider {",
      )
      .replace(
        legacyBootstrap,
        "// ExpoAppSceneDelegate starts React Native in the scene's window.",
      );
    return mod;
  });
};
