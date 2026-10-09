const base = require("./app.json").expo;

// Explicit, isolated acceptance variant. Production identity/signing is never
// changed to overwrite another app, and release builds remain disabled.
module.exports = () => {
  const acceptance =
    process.env.LUMORALINGO_LINKED_DICTIONARIES_ACCEPTANCE === "1";
  return {
    ...base,
    ...(acceptance
      ? { name: "Lumora Linked Dev", scheme: "lumoralingo-linkeddev" }
      : {}),
    android: {
      ...base.android,
      ...(acceptance ? { package: "com.lumoralingo.practice.linkeddev" } : {}),
    },
    extra: { ...base.extra, linkedDictionaryAcceptance: acceptance },
    plugins: [...base.plugins, "./plugins/with-linked-dictionaries"],
  };
};
