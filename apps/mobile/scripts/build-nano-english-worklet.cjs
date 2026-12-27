const fs = require("node:fs");
const path = require("node:path");
const { buildSync } = require("esbuild");

// A legacy-mode Worklets runtime has no Metro require() or RN globals. Close
// over the very same lexical code/data dependencies as the Web speech worker
// at build time; none of these module factories should run on the reader JS thread.
module.exports = function buildNanoEnglishWorklet() {
  const mobileRoot = path.resolve(__dirname, "..");
  const output = path.join(mobileRoot, ".expo", "nano-english-worklet.js");
  const { outputFiles } = buildSync({
    absWorkingDir: mobileRoot,
    stdin: {
      resolveDir: mobileRoot,
      contents: `import "fast-text-encoding";
        export { NanoEnglishLexicon } from "@noquitlingo/shared/speech/nano/english-lexicon";`,
    },
    platform: "browser",
    format: "iife",
    globalName: "English",
    target: "es2020",
    bundle: true,
    minify: true,
    write: false,
    define: {
      "process.env.NODE_ENV": '"production"',
      // Select the local UTF-8 codec, not Node Buffer or the DOM Blob/XHR path.
      window: "globalThis",
      Buffer: "undefined",
      Blob: "undefined",
      URL: "undefined",
      XMLHttpRequest: "undefined",
      TextEncoder: "globalThis.TextEncoder",
      TextDecoder: "globalThis.TextDecoder",
    },
  });
  const source = `export function open(bytes) {
    "worklet";
    ${outputFiles[0].text}
    globalThis.__noQuitLingoNanoEnglish = new English.NanoEnglishLexicon(bytes);
  }
  export function missingWords(text) {
    "worklet";
    return globalThis.__noQuitLingoNanoEnglish.missingWords(text);
  }
  export function finish(text, predictions) {
    "worklet";
    return globalThis.__noQuitLingoNanoEnglish.finish(text, predictions);
  }
`;
  if (!fs.existsSync(output) || fs.readFileSync(output, "utf8") !== source) {
    fs.mkdirSync(path.dirname(output), { recursive: true });
    const temp = `${output}.${process.pid}.tmp`;
    fs.writeFileSync(temp, source);
    fs.renameSync(temp, output);
  }
  return output;
};
