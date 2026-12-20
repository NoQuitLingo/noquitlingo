const { execFileSync } = require("node:child_process");
const path = require("node:path");

// Once per Metro process, before the asset graph is scanned. Dev clients use
// the Metro asset; Android and iOS releases embed it with their JS manifest.
execFileSync(
  process.execPath,
  [path.resolve(__dirname, "../../web/scripts/build-native-pdf-reader.mjs")],
  { stdio: ["ignore", "inherit", "inherit"] },
);
