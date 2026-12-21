// Ajv counts code points twice for minLength + maxLength. Long JPEG base64
// strings have no surrogate pairs, so Hermes can skip both JS character loops.
// The explicit .js path imports the original, not the standalone bundle alias.
const countCodePoints = require("ajv/dist/runtime/ucs2length.js").default;
const hasHighSurrogate = /[\uD800-\uDBFF]/;

exports.default = (value) =>
  value.length > 256 && !hasHighSurrogate.test(value)
    ? value.length
    : countCodePoints(value);
