const { withAndroidManifest, AndroidConfig } = require("@expo/config-plugins");
const ACTIVITY = "expo.modules.standalonelookup.ProcessTextActivity";

const withAndroidLookup = (config) =>
  withAndroidManifest(config, (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(
      mod.modResults,
    );
    // Effective application identity/label; normal MainActivity launch mode stays unchanged.
    const activity = {
      $: {
        "android:name": ACTIVITY,
        "android:label": config.name,
        "android:exported": "true",
        "android:launchMode": "standard",
        "android:taskAffinity": "",
        "android:allowTaskReparenting": "false",
        "android:excludeFromRecents": "true",
        "android:theme": "@style/NoQuitLingoLookupProxyTheme",
        "android:windowSoftInputMode": "stateAlwaysHidden|adjustResize",
      },
      "intent-filter": [
        {
          action: [
            { $: { "android:name": "android.intent.action.PROCESS_TEXT" } },
          ],
          category: [
            { $: { "android:name": "android.intent.category.DEFAULT" } },
          ],
          data: [{ $: { "android:mimeType": "text/plain" } }],
        },
      ],
    };
    application.activity = [
      ...(application.activity ?? []).filter(
        (item) => item.$?.["android:name"] !== ACTIVITY,
      ),
      activity,
    ];
    return mod;
  });

module.exports = (config) => {
  config = withAndroidLookup(config);
  return require("./with-lookup-ios-extension")(config);
};
