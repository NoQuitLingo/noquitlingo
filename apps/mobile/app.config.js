// Explicit, isolated acceptance variant. Production identity/signing is never
// changed to overwrite another app. Capability availability is independent.
module.exports = ({ config: base }) => {
  const acceptance =
    process.env.LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE === "1";
  // Bundled/offline checks get fresh app storage without replacing linkeddev.
  // This selector changes identity, not the native dictionary capability.
  const offlineAcceptance =
    acceptance &&
    process.env.LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE_VARIANT ===
      "offline";
  const acceptanceSuffix = offlineAcceptance ? "linkedoffline" : "linkeddev";
  const acceptanceName = `${base.name} Linked ${offlineAcceptance ? "Offline" : "Dev"}`;
  return {
    ...base,
    ...(acceptance
      ? {
          name: acceptanceName,
          scheme: `${base.scheme}-${acceptanceSuffix}`,
          // Native locale resources otherwise override the variant's launcher label.
          locales: Object.fromEntries(
            Object.entries(base.locales).map(([locale, file]) => {
              const metadata = require(file);
              return [
                locale,
                {
                  ios: { ...metadata.ios, CFBundleDisplayName: acceptanceName },
                  android: { ...metadata.android, app_name: acceptanceName },
                },
              ];
            }),
          ),
        }
      : {}),
    ios: {
      ...base.ios,
      usesAppleSignIn: !acceptance,
      ...(acceptance
        ? {
            bundleIdentifier: `${base.ios.bundleIdentifier}.${acceptanceSuffix}`,
          }
        : {}),
    },
    android: {
      ...base.android,
      ...(acceptance
        ? { package: `${base.android.package}.${acceptanceSuffix}` }
        : {}),
    },
    extra: {
      ...base.extra,
      linkedDictionaryAcceptance: acceptance,
      standaloneLookupFeasibility:
        process.env.LUMORALINGO_LOOKUP_FEASIBILITY === "1",
      linkedDictionariesEnabled:
        process.env.LUMORALINGO_LINKED_DICTIONARIES_ENABLED === undefined ||
        process.env.LUMORALINGO_LINKED_DICTIONARIES_ENABLED === "1",
    },
    plugins: [
      ...base.plugins,
      // Only the main app should claim the shared exp+<slug> development URL.
      ...(acceptance
        ? [["expo-dev-client", { addGeneratedScheme: false }]]
        : ["expo-apple-authentication"]),
      "expo-web-browser",
      "./plugins/with-android-release-optimizations",
      "./plugins/with-linked-dictionaries",
      "./plugins/with-standalone-lookup",
      "./plugins/with-native-tab-icons",
      "./plugins/with-ios-dictation",
      "./plugins/with-nano-speech",
      "react-native-bottom-tabs",
    ],
  };
};
