const base = require("./app.json").expo;

// Explicit, isolated acceptance variant. Production identity/signing is never
// changed to overwrite another app, and release builds remain disabled.
module.exports = () => {
  const acceptance =
    process.env.LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE === "1";
  // Bundled/offline checks get fresh app storage without replacing linkeddev.
  // The selector alone never enables the native dictionary capability.
  const offlineAcceptance =
    acceptance &&
    process.env.LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE_VARIANT ===
      "offline";
  const acceptanceSuffix = offlineAcceptance ? "linkedoffline" : "linkeddev";
  return {
    ...base,
    ...(acceptance
      ? {
          name: offlineAcceptance
            ? "Lumora Linked Offline"
            : "Lumora Linked Dev",
          scheme: `lumoralingo-${acceptanceSuffix}`,
        }
      : {}),
    android: {
      ...base.android,
      ...(acceptance
        ? { package: `com.lumoralingo.practice.${acceptanceSuffix}` }
        : {}),
    },
    extra: { ...base.extra, linkedDictionaryAcceptance: acceptance },
    plugins: [...base.plugins, "./plugins/with-linked-dictionaries"],
  };
};
