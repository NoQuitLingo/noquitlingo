const { callbackify } = require("node:util");
const { glob, globSync, hasMagic } = require("glob");

// The legacy callers pass path strings. Preserve Windows separators as paths
// without changing how glob escapes its own ignore patterns.
const normalize = (pattern) =>
  process.platform === "win32" ? pattern.replaceAll("\\", "/") : pattern;

const legacy = callbackify((pattern, options) =>
  glob(normalize(pattern), options),
);
legacy.glob = legacy;
legacy.sync = (pattern, options) => globSync(normalize(pattern), options);
legacy.hasMagic = (pattern, options) => hasMagic(normalize(pattern), options);

module.exports = legacy;
