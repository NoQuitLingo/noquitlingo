const {
  AndroidConfig,
  withAndroidManifest,
  withInfoPlist,
} = require("expo/config-plugins");

const PLAYBACK_SERVICE_NAME = "expo.modules.audio.service.AudioControlsService";

function withExpoAudioPlayback(config) {
  config = withInfoPlist(config, (pluginConfig) => {
    const modes = pluginConfig.modResults.UIBackgroundModes;
    if (!Array.isArray(modes)) {
      pluginConfig.modResults.UIBackgroundModes = [];
    }
    if (!pluginConfig.modResults.UIBackgroundModes.includes("audio")) {
      pluginConfig.modResults.UIBackgroundModes.push("audio");
    }
    // Public media requires HTTPS. Keep local development networking separate.
    const transportSecurity = {
      ...pluginConfig.modResults.NSAppTransportSecurity,
      NSAllowsArbitraryLoads: false,
      NSAllowsLocalNetworking: true,
    };
    // Retire broad media/web exemptions from earlier native builds.
    delete transportSecurity.NSAllowsArbitraryLoadsForMedia;
    delete transportSecurity.NSAllowsArbitraryLoadsInWebContent;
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
    application.$["android:usesCleartextTraffic"] = "false";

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
