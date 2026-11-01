const {
  AndroidConfig,
  withAndroidManifest,
  withInfoPlist,
} = require("expo/config-plugins");

const PLAYBACK_SERVICE_NAME = "expo.modules.audio.service.AudioControlsService";

function shouldAllowCleartextTraffic() {
  return process.env.EAS_BUILD_PROFILE !== "production";
}

function withExpoAudioPlayback(config) {
  config = withInfoPlist(config, (pluginConfig) => {
    const modes = pluginConfig.modResults.UIBackgroundModes;
    if (!Array.isArray(modes)) {
      pluginConfig.modResults.UIBackgroundModes = [];
    }
    if (!pluginConfig.modResults.UIBackgroundModes.includes("audio")) {
      pluginConfig.modResults.UIBackgroundModes.push("audio");
    }
    // Public podcast feeds can supply HTTP enclosures on arbitrary hosts.
    // Keep direct playback available without requiring the experimental proxy.
    const transportSecurity = {
      ...pluginConfig.modResults.NSAppTransportSecurity,
      NSAllowsArbitraryLoads: true,
    };
    // On iOS 10+, any of these keys makes NSAllowsArbitraryLoads ineffective.
    delete transportSecurity.NSAllowsArbitraryLoadsForMedia;
    delete transportSecurity.NSAllowsArbitraryLoadsInWebContent;
    delete transportSecurity.NSAllowsLocalNetworking;
    pluginConfig.modResults.NSAppTransportSecurity = transportSecurity;
    return pluginConfig;
  });

  config = AndroidConfig.Permissions.withPermissions(config, [
    "android.permission.FOREGROUND_SERVICE",
    "android.permission.FOREGROUND_SERVICE_MEDIA_PLAYBACK",
    "android.permission.WAKE_LOCK",
    "android.permission.MODIFY_AUDIO_SETTINGS",
  ]);

  return withAndroidManifest(config, (pluginConfig) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(
      pluginConfig.modResults,
    );
    if (shouldAllowCleartextTraffic()) {
      application.$["android:usesCleartextTraffic"] = "true";
    } else {
      delete application.$["android:usesCleartextTraffic"];
    }

    const services = application.service || [];
    const existing = services.find(
      (service) => service.$?.["android:name"] === PLAYBACK_SERVICE_NAME,
    );

    if (!existing) {
      services.push({
        $: {
          "android:exported": "false",
          "android:foregroundServiceType": "mediaPlayback",
          "android:name": PLAYBACK_SERVICE_NAME,
        },
        "intent-filter": [
          {
            action: [
              {
                $: {
                  "android:name": "androidx.media3.session.MediaSessionService",
                },
              },
            ],
          },
        ],
      });
      application.service = services;
    }

    return pluginConfig;
  });
}

module.exports = withExpoAudioPlayback;
