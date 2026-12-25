import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  verifyPdfFlatPageTreePatch,
  verifyPdfHttpFetchPatch,
} from "./verify-pdf-flat-page-tree-patch.mjs";

import { verifyPdfHierarchicalPageTreePatch } from "./verify-pdf-hierarchical-page-tree-patch.mjs";
import { verifyPdfHeadProbePatch } from "./verify-pdf-head-probe-patch.mjs";
import {
  installedPdfRuntimeDirectory,
  pdfImageDecoderFiles,
  pdfRuntimeAssetPrefix,
} from "./pdf-runtime-assets.mjs";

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
const require = createRequire(import.meta.url);
const installedPdfSource = await readFile(
  require.resolve("pdfjs-dist/build/pdf.mjs"),
  "utf8",
);
const installedWorkerSource = await readFile(
  require.resolve("pdfjs-dist/build/pdf.worker.mjs"),
  "utf8",
);

if (
  !installedPdfSource.includes("rawNoQuitLingoVerifiedFlatPageTree") ||
  !installedPdfSource.includes("noQuitLingoVerifiedFlatPageTree,")
) {
  violations.push(
    "installed PDF.js display build is missing the verified page-tree option",
  );
}
if (
  !installedPdfSource.includes("rawNoQuitLingoVerifiedPageTree") ||
  !installedWorkerSource.includes("normalizeNoQuitLingoVerifiedPageTree") ||
  !installedWorkerSource.includes("getNoQuitLingoVerifiedPageDict") ||
  !installedWorkerSource.includes(
    "NoQuitLingo verified page-tree fast path rejected",
  )
) {
  violations.push("installed PDF.js is missing verified hierarchical lookup");
}
if (
  !installedPdfSource.includes("noQuitLingoUseHeadProbe") ||
  !installedPdfSource.includes('useHead ? "HEAD" : "GET"')
) {
  violations.push(
    "installed PDF display build is missing the bounded HEAD probe",
  );
}
if (
  !installedPdfSource.includes('typeof src.noQuitLingoFetch === "function"')
) {
  violations.push(
    "installed PDF.js display build is missing the scoped HTTP fetch callback",
  );
}
if (
  !installedWorkerSource.includes("getNoQuitLingoVerifiedFlatPageDict") ||
  !installedWorkerSource.includes(
    "NoQuitLingo verified flat page-tree fast path rejected",
  ) ||
  !installedWorkerSource.includes(
    'await this.ensureDoc("checkLastPage", [recoveryMode])',
  )
) {
  violations.push(
    "installed PDF worker is missing the verified flat page-tree lookup patch",
  );
}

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

if (
  ![...moduleAssets.values()].some(
    (contents) =>
      contents.includes(".noQuitLingoFetch") && contents.includes("._source"),
  )
) {
  violations.push(
    "emitted PDF.js display bundle is missing the scoped HTTP fetch seam",
  );
}

// A bundled worker alone is insufficient for scanned PDFs: missing codecs can
// resolve image objects to null and still fulfill a completely white canvas.
for (const name of pdfImageDecoderFiles) {
  try {
    const bundled = await readFile(
      new URL(`../dist/${pdfRuntimeAssetPrefix}${name}`, import.meta.url),
    );
    const installed = await readFile(
      path.join(installedPdfRuntimeDirectory, name),
    );
    if (!bundled.equals(installed)) {
      violations.push(
        `PDF decoder ${name} differs from the installed PDF.js version`,
      );
    }
  } catch {
    violations.push(
      `missing bundled PDF decoder ${pdfRuntimeAssetPrefix}${name}`,
    );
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
  } else if (
    !moduleAssets
      .get(path.posix.basename(bundledWorkerImport))
      ?.includes("NoQuitLingo verified page-tree fast path rejected")
  ) {
    violations.push(
      "emitted PDF worker is missing verified hierarchical lookup",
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

try {
  await verifyPdfFlatPageTreePatch();
  await verifyPdfHttpFetchPatch();
  console.log("PDF HEAD probe:", await verifyPdfHeadProbePatch());
  console.log(
    "PDF hierarchical lookup:",
    await verifyPdfHierarchicalPageTreePatch(),
  );
} catch (error) {
  violations.push(
    `PDF patch behavior check failed: ${error instanceof Error ? error.message : String(error)}`,
  );
}

if (violations.length > 0) {
  throw new Error(
    `PDF worker was not bundled for browser execution:\n${violations
      .map((violation) => `- ${violation}`)
      .join("\n")}`,
  );
}

console.log("PDF worker bundle contract passed.");
