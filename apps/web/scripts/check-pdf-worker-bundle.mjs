import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const unresolvedWorkerSpecifier = "pdfjs-dist/build/pdf.worker.mjs";
const assetsDirectory = fileURLToPath(
  new URL("../dist/assets/", import.meta.url),
);
const assetNames = await readdir(assetsDirectory);
const moduleAssetNames = assetNames.filter((name) =>
  /\.(?:js|mjs)$/.test(name),
);
const moduleAssets = new Map();
const violations = [];

for (const assetName of moduleAssetNames) {
  const contents = await readFile(
    path.join(assetsDirectory, assetName),
    "utf8",
  );
  moduleAssets.set(assetName, contents);

  if (contents.includes(unresolvedWorkerSpecifier)) {
    violations.push(`${assetName} contains the bare worker import`);
  }

  for (const match of contents.matchAll(
    /data:text\/javascript;base64,([A-Za-z0-9+/=]+)/g,
  )) {
    const decodedModule = Buffer.from(match[1], "base64").toString("utf8");
    if (decodedModule.includes(unresolvedWorkerSpecifier)) {
      violations.push(
        `${assetName} embeds the bare worker import in a data URL`,
      );
    }
  }
}

const compatibilityWorkerNames = moduleAssetNames.filter((name) =>
  /^pdfWorkerCompat-.+\.(?:js|mjs)$/.test(name),
);
if (compatibilityWorkerNames.length !== 1) {
  violations.push(
    `expected one emitted PDF compatibility worker, found ${compatibilityWorkerNames.length}`,
  );
} else {
  const compatibilityWorkerName = compatibilityWorkerNames[0];
  const compatibilityWorker = moduleAssets.get(compatibilityWorkerName);
  const bundledWorkerImport = compatibilityWorker?.match(
    /import\(["'](\.\/pdf\.worker-.+\.(?:js|mjs))["']\)/,
  )?.[1];

  if (!bundledWorkerImport) {
    violations.push(
      `${compatibilityWorkerName} does not import a relative bundled PDF worker`,
    );
  } else if (!assetNames.includes(path.posix.basename(bundledWorkerImport))) {
    violations.push(
      `${compatibilityWorkerName} references missing asset ${bundledWorkerImport}`,
    );
  }

  const configuredByApplication = [...moduleAssets].some(
    ([assetName, contents]) =>
      assetName !== compatibilityWorkerName &&
      contents.includes(compatibilityWorkerName),
  );
  if (!configuredByApplication) {
    violations.push(
      `${compatibilityWorkerName} is not referenced by an application bundle`,
    );
  }
}

if (violations.length > 0) {
  throw new Error(
    `PDF worker was not bundled for browser execution:\n${violations
      .map((violation) => `- ${violation}`)
      .join("\n")}`,
  );
}

console.log("PDF worker bundle contract passed.");
