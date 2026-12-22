import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";

import {
  getStoryGroup,
  sanitizeStoryId,
} from "../../../scripts/storybook-groups.mjs";

export const CATALOG_SCHEMA_VERSION = 1;
export const CATALOG_MANIFEST_NAME = "catalog-manifest.json";

function compareStable(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

function toPosixPath(value) {
  return String(value).split(path.sep).join("/");
}

function sanitizePathSegment(value) {
  const ascii = String(value ?? "")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, "_");
  return sanitizeStoryId(ascii).replaceAll("/", "_");
}

function categoryMatchesGroup(category, group) {
  return category.groups.some(
    (candidate) => group === candidate || group.startsWith(`${candidate}/`),
  );
}

export function validateCatalogTaxonomy(taxonomy) {
  if (!taxonomy || !Array.isArray(taxonomy.categories)) {
    throw new Error("Storybook catalog taxonomy must contain categories");
  }

  const folders = new Set();
  const groups = new Map();
  for (const category of taxonomy.categories) {
    if (
      !category?.folder ||
      !category?.label ||
      !Array.isArray(category.groups)
    ) {
      throw new Error(
        "Every Storybook catalog category needs folder, label, and groups",
      );
    }
    if (/[^\x20-\x7e]/.test(category.folder)) {
      throw new Error(
        `Storybook catalog folders must be ASCII: ${category.folder}`,
      );
    }
    if (folders.has(category.folder)) {
      throw new Error(`Duplicate Storybook catalog folder: ${category.folder}`);
    }
    folders.add(category.folder);
    for (const group of category.groups) {
      if (groups.has(group)) {
        throw new Error(
          `Storybook group ${group} is assigned to both ${groups.get(group)} and ${category.folder}`,
        );
      }
      groups.set(group, category.folder);
    }
  }
  return taxonomy;
}

export function classifyStoryEntries(entries, taxonomy) {
  validateCatalogTaxonomy(taxonomy);
  const classified = [];
  const unmatched = [];
  const ambiguous = [];
  const scenarioFolders = new Map();

  for (const entry of entries ?? []) {
    const group = getStoryGroup(entry);
    const matches = taxonomy.categories.filter((category) =>
      categoryMatchesGroup(category, group),
    );
    if (matches.length === 0) {
      unmatched.push(`${entry.id} (${group})`);
      continue;
    }
    if (matches.length > 1) {
      ambiguous.push(
        `${entry.id} (${group}: ${matches.map((item) => item.folder).join(", ")})`,
      );
      continue;
    }

    const category = matches[0];
    const scenarioFolder = sanitizePathSegment(group.split("/").at(-1));
    const collisionKey = `${category.folder}/${scenarioFolder}`;
    const previousGroup = scenarioFolders.get(collisionKey);
    if (previousGroup && previousGroup !== group) {
      throw new Error(
        `Storybook scenario folder collision: ${previousGroup} and ${group} both map to ${collisionKey}`,
      );
    }
    scenarioFolders.set(collisionKey, group);
    classified.push({
      ...entry,
      title: group,
      categoryFolder: category.folder,
      categoryLabel: category.label,
      scenario: group,
      scenarioFolder,
    });
  }

  if (unmatched.length || ambiguous.length) {
    const details = [];
    if (unmatched.length) {
      details.push(`unmatched: ${unmatched.join("; ")}`);
    }
    if (ambiguous.length) {
      details.push(`ambiguous: ${ambiguous.join("; ")}`);
    }
    throw new Error(
      `Storybook catalog taxonomy does not cover the live index (${details.join(" | ")}). Update storybook-catalog-taxonomy.json before capturing.`,
    );
  }

  return classified.sort((left, right) => compareStable(left.id, right.id));
}

function artifactFilename(index, total, storyId, extension) {
  const digits = Math.max(3, String(total).length);
  return `${String(index + 1).padStart(digits, "0")}-${sanitizePathSegment(storyId)}.${extension}`;
}

export function createCatalogManifest({
  outputRoot,
  entries,
  taxonomy,
  options,
  runtime,
  startedAt = new Date().toISOString(),
}) {
  const classified = classifyStoryEntries(entries, taxonomy);
  const stories = classified.map((entry, index) => {
    const base = path.join(entry.categoryFolder, entry.scenarioFolder);
    return {
      order: index + 1,
      id: entry.id,
      title: entry.title,
      name: entry.name ?? null,
      type: entry.type === "docs" ? "docs" : "story",
      categoryFolder: entry.categoryFolder,
      categoryLabel: entry.categoryLabel,
      scenario: entry.scenario,
      scenarioFolder: entry.scenarioFolder,
      status: "pending",
      screenshotRelativePath: toPosixPath(
        path.join(
          base,
          "screenshots",
          artifactFilename(index, classified.length, entry.id, "png"),
        ),
      ),
      treeRelativePath: options.trees
        ? toPosixPath(
            path.join(
              base,
              "trees",
              artifactFilename(index, classified.length, entry.id, "json"),
            ),
          )
        : null,
      png: null,
      sha256: null,
      lastError: null,
      attempts: [],
    };
  });

  const artifactPaths = new Set();
  for (const story of stories) {
    if (artifactPaths.has(story.screenshotRelativePath)) {
      throw new Error(
        `Storybook IDs collide on an ASCII artifact path: ${story.screenshotRelativePath}`,
      );
    }
    artifactPaths.add(story.screenshotRelativePath);
  }

  return {
    schemaVersion: CATALOG_SCHEMA_VERSION,
    target: "mobile-storybook-catalog",
    startedAt,
    updatedAt: startedAt,
    finishedAt: null,
    status: "running",
    outputRoot: path.resolve(outputRoot),
    taxonomyVersion: taxonomy.version ?? null,
    options,
    runtime,
    expected: stories.length,
    captured: 0,
    missing: stories.length,
    attempts: [],
    stories,
  };
}

export function assertResumeCompatible(manifest, entries, taxonomy) {
  if (manifest?.schemaVersion !== CATALOG_SCHEMA_VERSION) {
    throw new Error(
      `Unsupported Storybook catalog manifest schema: ${manifest?.schemaVersion ?? "missing"}`,
    );
  }
  const classified = classifyStoryEntries(entries, taxonomy);
  const expected = classified.map((entry) => ({
    id: entry.id,
    title: entry.title,
    categoryFolder: entry.categoryFolder,
    scenarioFolder: entry.scenarioFolder,
  }));
  const existing = manifest.stories.map((story) => ({
    id: story.id,
    title: story.title,
    categoryFolder: story.categoryFolder,
    scenarioFolder: story.scenarioFolder,
  }));
  if (JSON.stringify(existing) !== JSON.stringify(expected)) {
    throw new Error(
      "The live Storybook index or catalog taxonomy changed since this output was created. Start a new output directory instead of mixing evidence sets.",
    );
  }
}

export function getPendingStoryIds(manifest) {
  return manifest.stories
    .filter((story) => story.status !== "captured")
    .map((story) => story.id);
}

export function nextAttemptNumber(manifest, existingDirectoryNames = []) {
  const recorded = manifest?.attempts?.map((attempt) => attempt.number) ?? [];
  const onDisk = existingDirectoryNames
    .map((name) => Number(name))
    .filter((value) => Number.isInteger(value) && value > 0);
  return Math.max(0, ...recorded, ...onDisk) + 1;
}

async function linkOrCopy(sourcePath, destinationPath) {
  await fs.mkdir(path.dirname(destinationPath), { recursive: true });
  await fs.rm(destinationPath, { force: true });
  try {
    await fs.link(sourcePath, destinationPath);
  } catch (error) {
    if (!["EXDEV", "EPERM", "EACCES", "ENOTSUP"].includes(error?.code)) {
      throw error;
    }
    await fs.copyFile(sourcePath, destinationPath);
  }
}

function readPngMetadata(buffer) {
  const signature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  if (
    !Buffer.isBuffer(buffer) ||
    buffer.length < 24 ||
    !buffer.subarray(0, 8).equals(signature)
  ) {
    throw new Error("Artifact is not a valid PNG file");
  }
  const width = buffer.readUInt32BE(16);
  const height = buffer.readUInt32BE(20);
  if (width <= 0 || height <= 0) {
    throw new Error("PNG dimensions are invalid");
  }
  return { bytes: buffer.length, width, height };
}

export async function mergeCaptureAttempt({
  manifest,
  summary,
  attemptNumber,
  outputRoot,
}) {
  if (manifest.attempts.some((attempt) => attempt.number === attemptNumber)) {
    return { imported: false, captured: 0 };
  }

  const storyById = new Map(manifest.stories.map((story) => [story.id, story]));
  let captured = 0;
  for (const artifact of summary.artifacts ?? []) {
    const story = storyById.get(artifact.id);
    if (!story) {
      throw new Error(
        `Capture attempt returned an unexpected Storybook ID: ${artifact.id}`,
      );
    }
    story.attempts.push({
      number: attemptNumber,
      status: artifact.status,
      error: artifact.error ?? null,
      warnings: artifact.warnings ?? [],
    });

    if (artifact.status !== "captured") {
      if (story.status !== "captured") {
        story.status = "pending";
        story.lastError = artifact.error ?? artifact.skipReason ?? null;
      }
      continue;
    }

    const sourcePath = path.resolve(artifact.outputPath);
    const buffer = await fs.readFile(sourcePath);
    const png = readPngMetadata(buffer);
    const destinationPath = path.join(
      outputRoot,
      ...story.screenshotRelativePath.split("/"),
    );
    await linkOrCopy(sourcePath, destinationPath);
    story.png = png;
    story.sha256 = crypto.createHash("sha256").update(buffer).digest("hex");

    let complete = true;
    if (story.treeRelativePath) {
      if (artifact.treePath) {
        const treeDestination = path.join(
          outputRoot,
          ...story.treeRelativePath.split("/"),
        );
        await linkOrCopy(path.resolve(artifact.treePath), treeDestination);
      } else {
        complete = false;
      }
    }
    story.status = complete ? "captured" : "pending";
    story.lastError = complete ? null : "accessibility tree was not captured";
    if (complete) captured += 1;
  }

  manifest.attempts.push({
    number: attemptNumber,
    status: summary.status,
    startedAt: summary.startedAt ?? null,
    finishedAt: summary.finishedAt ?? null,
    expected: summary.expected ?? 0,
    captured: summary.captured ?? 0,
    failed: summary.failed ?? 0,
    skipped: summary.skipped ?? 0,
    retryStoryIds: summary.retryStoryIds ?? [],
    infrastructureFailure: summary.infrastructureFailure ?? null,
    summaryRelativePath: toPosixPath(
      path.relative(outputRoot, path.resolve(summary.summaryPath)),
    ),
  });
  manifest.captured = manifest.stories.filter(
    (story) => story.status === "captured",
  ).length;
  manifest.missing = manifest.expected - manifest.captured;
  manifest.updatedAt = new Date().toISOString();
  return { imported: true, captured };
}

export async function writeJsonAtomic(filePath, value) {
  await fs.mkdir(path.dirname(filePath), { recursive: true });
  const temporaryPath = `${filePath}.${process.pid}.tmp`;
  await fs.writeFile(
    temporaryPath,
    `${JSON.stringify(value, null, 2)}\n`,
    "utf8",
  );
  try {
    await fs.rename(temporaryPath, filePath);
  } catch (error) {
    if (!["EEXIST", "EPERM"].includes(error?.code)) throw error;
    await fs.rm(filePath, { force: true });
    await fs.rename(temporaryPath, filePath);
  }
}

function resolveRelativePath(outputRoot, relativePath) {
  return path.join(outputRoot, ...relativePath.split("/"));
}

function escapeMarkup(value) {
  return String(value ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function truncateLabel(value, maximum = 38) {
  const normalized = String(value ?? "")
    .replace(/\s+/g, " ")
    .trim();
  return normalized.length > maximum
    ? `${normalized.slice(0, maximum - 3)}...`
    : normalized;
}

function relativeHref(fromDirectory, targetPath) {
  return toPosixPath(path.relative(fromDirectory, targetPath))
    .split("/")
    .map((segment) =>
      segment === ".." ? segment : encodeURIComponent(segment),
    )
    .join("/");
}

async function walkFiles(root) {
  const files = [];
  async function visit(directory) {
    let entries;
    try {
      entries = await fs.readdir(directory, { withFileTypes: true });
    } catch (error) {
      if (error?.code === "ENOENT") return;
      throw error;
    }
    for (const entry of entries) {
      const entryPath = path.join(directory, entry.name);
      if (entry.isDirectory()) await visit(entryPath);
      else if (entry.isFile()) files.push(entryPath);
    }
  }
  await visit(root);
  return files;
}

export function markInvalidArtifactsPending(manifest, verification) {
  const invalidIds = new Set([
    ...(verification.missingStoryIds ?? []),
    ...(verification.invalidPngs ?? []).map((item) => item.id),
    ...(verification.hashMismatches ?? []).map((item) => item.id),
    ...(verification.missingTrees ?? []).map((item) => item.id),
  ]);
  for (const story of manifest.stories) {
    if (invalidIds.has(story.id)) {
      story.status = "pending";
      story.lastError = "canonical artifact failed resume validation";
    }
  }
  manifest.captured = manifest.stories.filter(
    (story) => story.status === "captured",
  ).length;
  manifest.missing = manifest.expected - manifest.captured;
  return Array.from(invalidIds);
}

export async function verifyCatalogArtifacts(manifest, outputRoot) {
  const artifacts = [];
  const invalidPngs = [];
  const missingStoryIds = [];
  const hashMismatches = [];
  const missingTrees = [];
  const hashes = new Map();
  const dimensions = new Map();
  const expectedPaths = new Set(
    manifest.stories.map((story) => story.screenshotRelativePath),
  );

  for (const story of manifest.stories) {
    const screenshotPath = resolveRelativePath(
      outputRoot,
      story.screenshotRelativePath,
    );
    if (story.status !== "captured") {
      missingStoryIds.push(story.id);
      artifacts.push({
        id: story.id,
        status: "missing",
        relativePath: story.screenshotRelativePath,
      });
      continue;
    }

    try {
      const buffer = await fs.readFile(screenshotPath);
      const png = readPngMetadata(buffer);
      const sha256 = crypto.createHash("sha256").update(buffer).digest("hex");
      if (story.sha256 && story.sha256 !== sha256) {
        hashMismatches.push({
          id: story.id,
          expected: story.sha256,
          actual: sha256,
        });
      }
      const hashStories = hashes.get(sha256) ?? [];
      hashStories.push(story.id);
      hashes.set(sha256, hashStories);
      const dimensionKey = `${png.width}x${png.height}`;
      dimensions.set(dimensionKey, (dimensions.get(dimensionKey) ?? 0) + 1);
      artifacts.push({
        id: story.id,
        status: "valid",
        relativePath: story.screenshotRelativePath,
        absolutePath: screenshotPath,
        png,
        sha256,
      });
    } catch (error) {
      invalidPngs.push({
        id: story.id,
        relativePath: story.screenshotRelativePath,
        error: error instanceof Error ? error.message : String(error),
      });
      artifacts.push({
        id: story.id,
        status: "invalid",
        relativePath: story.screenshotRelativePath,
      });
    }

    if (manifest.options?.trees && story.treeRelativePath) {
      if (
        !(await fs
          .stat(resolveRelativePath(outputRoot, story.treeRelativePath))
          .catch(() => null))
      ) {
        missingTrees.push({
          id: story.id,
          relativePath: story.treeRelativePath,
        });
      }
    }
  }

  const actualPngPaths = [];
  const categoryFolders = Array.from(
    new Set(manifest.stories.map((story) => story.categoryFolder)),
  );
  for (const folder of categoryFolders) {
    const files = await walkFiles(path.join(outputRoot, folder));
    for (const filePath of files.filter((item) =>
      item.toLowerCase().endsWith(".png"),
    )) {
      actualPngPaths.push(toPosixPath(path.relative(outputRoot, filePath)));
    }
  }
  const unexpectedPngs = actualPngPaths
    .filter((relativePath) => !expectedPaths.has(relativePath))
    .sort(compareStable);
  const duplicateHashes = Array.from(hashes.entries())
    .filter(([, storyIds]) => storyIds.length > 1)
    .map(([sha256, storyIds]) => ({ sha256, storyIds }));
  const dimensionSets = Array.from(dimensions.entries()).map(
    ([size, count]) => ({ size, count }),
  );
  const passed =
    missingStoryIds.length === 0 &&
    invalidPngs.length === 0 &&
    hashMismatches.length === 0 &&
    missingTrees.length === 0 &&
    unexpectedPngs.length === 0 &&
    dimensionSets.length === 1;

  return {
    target: "mobile-storybook-catalog",
    generatedAt: new Date().toISOString(),
    outputRoot: path.resolve(outputRoot),
    status: passed ? "passed" : "failed",
    expected: manifest.expected,
    valid: artifacts.filter((artifact) => artifact.status === "valid").length,
    missingStoryIds,
    invalidPngs,
    hashMismatches,
    missingTrees,
    unexpectedPngs,
    dimensionSets,
    duplicateHashes,
    artifacts,
    gates: {
      activeStorySelection: {
        status: passed ? "passed" : "incomplete",
        detail:
          "The capture runner requires two consecutive active Storybook ID reads before each screenshot.",
      },
      artifactIntegrity: {
        status: passed ? "passed" : "failed",
        detail:
          "Canonical PNG signatures, dimensions, hashes, expected IDs, and optional trees were checked.",
      },
      semanticContent: {
        status: "manual",
        detail:
          "The catalog does not infer story-specific required or forbidden content.",
      },
      visualReview: {
        status: "manual",
        detail:
          "Open index.html and inspect every contact sheet before visual acceptance.",
      },
    },
  };
}

export function buildContactSheetSvg({
  title,
  stories,
  outputRoot,
  contactSheetPath,
}) {
  const columns = Math.min(6, Math.max(1, stories.length));
  const cardWidth = 224;
  const cardHeight = 548;
  const gap = 12;
  const margin = 24;
  const headerHeight = 72;
  const rows = Math.max(1, Math.ceil(stories.length / columns));
  const width = Math.max(
    720,
    margin * 2 + columns * cardWidth + (columns - 1) * gap,
  );
  const height = headerHeight + margin + rows * cardHeight + (rows - 1) * gap;
  const tiles = stories
    .map((story, index) => {
      const column = index % columns;
      const row = Math.floor(index / columns);
      const x = margin + column * (cardWidth + gap);
      const y = headerHeight + row * (cardHeight + gap);
      const screenshotPath = resolveRelativePath(
        outputRoot,
        story.screenshotRelativePath,
      );
      const href = relativeHref(path.dirname(contactSheetPath), screenshotPath);
      const primary = truncateLabel(
        `${String(story.order).padStart(3, "0")} ${story.name ?? story.id}`,
        34,
      );
      const secondary = truncateLabel(story.scenario.split("/").at(-1), 34);
      return `  <g transform="translate(${x} ${y})">
    <rect width="${cardWidth}" height="536" rx="10" fill="#1b1e24" stroke="#343943" />
    <image x="8" y="8" width="208" height="450" href="${escapeMarkup(href)}" preserveAspectRatio="xMidYMid meet" />
    <text x="10" y="484" fill="#f4f6f8" font-family="Arial, sans-serif" font-size="13">${escapeMarkup(primary)}</text>
    <text x="10" y="508" fill="#aeb6c2" font-family="Arial, sans-serif" font-size="12">${escapeMarkup(secondary)}</text>
  </g>`;
    })
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <rect width="100%" height="100%" fill="#111318" />
  <text x="${margin}" y="42" fill="#ffffff" font-family="Arial, sans-serif" font-size="24" font-weight="700">${escapeMarkup(title)}</text>
  <text x="${margin}" y="63" fill="#9da7b5" font-family="Arial, sans-serif" font-size="12">Machine-generated review index; inspect the full-resolution PNGs for details.</text>
${tiles}
</svg>
`;
}

function groupStories(stories, keySelector) {
  const groups = new Map();
  for (const story of stories) {
    const key = keySelector(story);
    const values = groups.get(key) ?? [];
    values.push(story);
    groups.set(key, values);
  }
  return groups;
}

function buildGalleryHtml({ manifest, verification, contactSheets }) {
  const validIds = new Set(
    verification.artifacts
      .filter((artifact) => artifact.status === "valid")
      .map((artifact) => artifact.id),
  );
  const categories = groupStories(
    manifest.stories,
    (story) => story.categoryFolder,
  );
  const sections = Array.from(categories.entries())
    .map(([folder, stories]) => {
      const label = stories[0]?.categoryLabel ?? folder;
      const scenarios = groupStories(stories, (story) => story.scenario);
      const scenarioSections = Array.from(scenarios.entries())
        .map(([scenario, scenarioStories]) => {
          const cards = scenarioStories
            .map((story) => {
              if (!validIds.has(story.id)) {
                return `<article class="card missing"><div class="placeholder">Missing</div><h4>${escapeMarkup(story.name ?? story.id)}</h4><code>${escapeMarkup(story.id)}</code></article>`;
              }
              const href = story.screenshotRelativePath
                .split("/")
                .map(encodeURIComponent)
                .join("/");
              return `<article class="card"><a href="${escapeMarkup(href)}"><img src="${escapeMarkup(href)}" alt="${escapeMarkup(story.name ?? story.id)}" loading="lazy" /></a><h4>${escapeMarkup(story.name ?? story.id)}</h4><code>${escapeMarkup(story.id)}</code></article>`;
            })
            .join("\n");
          return `<section class="scenario"><h3>${escapeMarkup(scenario)} <span>${scenarioStories.length}</span></h3><div class="grid">${cards}</div></section>`;
        })
        .join("\n");
      const sheets = contactSheets
        .filter((sheet) => sheet.categoryFolder === folder)
        .map(
          (sheet) =>
            `<a href="${escapeMarkup(sheet.relativePath)}">Contact sheet ${sheet.page}</a>`,
        )
        .join(" ");
      return `<section class="category" id="${escapeMarkup(folder)}"><h2>${escapeMarkup(label)} <small>${escapeMarkup(folder)} - ${stories.length} stories</small></h2><nav class="sheets">${sheets || "No completed contact sheet"}</nav>${scenarioSections}</section>`;
    })
    .join("\n");

  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>NoQuitLingo Mobile Storybook Catalog</title>
  <style>
    :root { color-scheme: dark; font-family: Inter, Arial, sans-serif; background: #111318; color: #f4f6f8; }
    body { margin: 0; padding: 24px; }
    header { max-width: 1100px; margin: 0 auto 36px; }
    header p { color: #aeb6c2; line-height: 1.5; }
    .warning { border: 1px solid #9f7a2f; background: #2b2417; padding: 12px 16px; border-radius: 10px; }
    .category { margin: 0 auto 56px; max-width: 1500px; }
    h2 { border-bottom: 1px solid #343943; padding-bottom: 10px; }
    h2 small, h3 span { color: #9da7b5; font-size: 0.65em; font-weight: 400; }
    h3 { margin-top: 30px; }
    .sheets { display: flex; flex-wrap: wrap; gap: 12px; }
    a { color: #8dc7ff; }
    .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(190px, 1fr)); gap: 14px; }
    .card { min-width: 0; background: #1b1e24; border: 1px solid #343943; border-radius: 12px; padding: 10px; }
    .card img, .placeholder { display: block; width: 100%; aspect-ratio: 390 / 844; object-fit: contain; background: #090a0c; border-radius: 8px; }
    .placeholder { display: grid; place-items: center; color: #f5a3a3; }
    .card h4 { margin: 10px 0 6px; overflow-wrap: anywhere; }
    .card code { display: block; color: #9da7b5; font-size: 11px; overflow-wrap: anywhere; }
    .missing { border-color: #8a4040; }
  </style>
</head>
<body>
<header>
  <h1>NoQuitLingo Mobile Storybook Catalog</h1>
  <p>${verification.valid}/${verification.expected} validated screenshots across ${categories.size} business areas. Machine status: <strong>${escapeMarkup(verification.status)}</strong>.</p>
  <p class="warning">Machine checks do not constitute visual approval. Review every contact sheet and open full-resolution PNGs for ambiguous tiles.</p>
  <p><a href="artifact-index.json">Artifact index</a> - <a href="verification.json">Verification report</a> - <a href="catalog-manifest.json">Capture manifest</a> - <a href="diagnostics/diagnostics.json">Diagnostics</a></p>
</header>
${sections}
</body>
</html>
`;
}

function buildReadme({ manifest, verification, contactSheets }) {
  return `# NoQuitLingo Mobile Storybook Capture Catalog

- Status: ${verification.status}
- Expected stories: ${manifest.expected}
- Valid screenshots: ${verification.valid}
- Capture attempts: ${manifest.attempts.length}
- Contact sheets: ${contactSheets.length}
- Output root: \`${path.resolve(manifest.outputRoot)}\`

## Review workflow

1. Open \`index.html\`.
2. Inspect every file under \`contact-sheets/\`.
3. Open the full-resolution PNG when a tile is ambiguous.
4. Check \`verification.json\` and \`diagnostics/diagnostics.json\` before acceptance.

Machine validation covers the expected Storybook IDs, PNG signatures, dimensions,
hashes, canonical paths, and optional accessibility trees. It does not prove that
story-specific semantic content or visual layout is correct. Those gates remain
manual by design.

## Resume an incomplete run

\`pnpm storybook:mobile:capture:catalog -- --output "${path.resolve(manifest.outputRoot)}" --resume\`
`;
}

export async function writeCatalogReports({ manifest, outputRoot, taxonomy }) {
  const generatedAt = new Date().toISOString();
  const contactRoot = path.join(outputRoot, "contact-sheets");
  await fs.rm(contactRoot, { recursive: true, force: true });
  await fs.mkdir(contactRoot, { recursive: true });

  const verification = await verifyCatalogArtifacts(manifest, outputRoot);
  const validIds = new Set(
    verification.artifacts
      .filter((artifact) => artifact.status === "valid")
      .map((artifact) => artifact.id),
  );
  const contactSheets = [];

  for (const category of taxonomy.categories) {
    const categoryStories = manifest.stories.filter(
      (story) => story.categoryFolder === category.folder,
    );
    if (categoryStories.length === 0) continue;
    const scenarios = groupStories(
      categoryStories,
      (story) => story.scenarioFolder,
    );
    for (const [scenarioFolder, stories] of scenarios) {
      const scenarioRoot = path.join(
        outputRoot,
        category.folder,
        scenarioFolder,
      );
      const captured = stories.filter((story) => validIds.has(story.id)).length;
      await writeJsonAtomic(path.join(scenarioRoot, "summary.json"), {
        target: "mobile-storybook-scenario",
        generatedAt,
        category: category.label,
        categoryFolder: category.folder,
        scenario: stories[0].scenario,
        expected: stories.length,
        captured,
        status: captured === stories.length ? "passed" : "partial",
        stories: stories.map((story) => ({
          id: story.id,
          name: story.name,
          status: validIds.has(story.id) ? "captured" : "missing",
          screenshotRelativePath: story.screenshotRelativePath,
          treeRelativePath: story.treeRelativePath,
        })),
      });
    }

    const capturedStories = categoryStories.filter((story) =>
      validIds.has(story.id),
    );
    const pages = [];
    for (let index = 0; index < capturedStories.length; index += 18) {
      pages.push(capturedStories.slice(index, index + 18));
    }
    for (let pageIndex = 0; pageIndex < pages.length; pageIndex += 1) {
      const fileName = `${category.folder}-${String(pageIndex + 1).padStart(2, "0")}.svg`;
      const sheetPath = path.join(contactRoot, fileName);
      await fs.writeFile(
        sheetPath,
        buildContactSheetSvg({
          title: `${category.label} (${pageIndex + 1}/${pages.length})`,
          stories: pages[pageIndex],
          outputRoot,
          contactSheetPath: sheetPath,
        }),
        "utf8",
      );
      contactSheets.push({
        categoryFolder: category.folder,
        categoryLabel: category.label,
        page: pageIndex + 1,
        count: pages[pageIndex].length,
        relativePath: toPosixPath(path.relative(outputRoot, sheetPath)),
        absolutePath: sheetPath,
      });
    }

    await writeJsonAtomic(
      path.join(outputRoot, category.folder, "summary.json"),
      {
        target: "mobile-storybook-category",
        generatedAt,
        category: category.label,
        categoryFolder: category.folder,
        expected: categoryStories.length,
        captured: capturedStories.length,
        status:
          capturedStories.length === categoryStories.length
            ? "passed"
            : "partial",
        scenarios: Array.from(scenarios.entries()).map(
          ([scenarioFolder, stories]) => ({
            scenario: stories[0].scenario,
            scenarioFolder,
            expected: stories.length,
            captured: stories.filter((story) => validIds.has(story.id)).length,
          }),
        ),
        contactSheets: contactSheets
          .filter((sheet) => sheet.categoryFolder === category.folder)
          .map((sheet) => sheet.relativePath),
      },
    );
  }

  const artifactIndex = {
    target: "mobile-storybook-catalog",
    generatedAt,
    outputRoot: path.resolve(outputRoot),
    status: verification.status,
    expected: manifest.expected,
    captured: verification.valid,
    categories: taxonomy.categories
      .map((category) => {
        const stories = manifest.stories.filter(
          (story) => story.categoryFolder === category.folder,
        );
        return {
          label: category.label,
          folder: category.folder,
          expected: stories.length,
          captured: stories.filter((story) => validIds.has(story.id)).length,
        };
      })
      .filter((category) => category.expected > 0),
    artifacts: manifest.stories.map((story) => ({
      order: story.order,
      id: story.id,
      title: story.title,
      name: story.name,
      category: story.categoryLabel,
      categoryFolder: story.categoryFolder,
      scenario: story.scenario,
      scenarioFolder: story.scenarioFolder,
      status: validIds.has(story.id) ? "captured" : "missing",
      screenshotRelativePath: story.screenshotRelativePath,
      screenshotPath: resolveRelativePath(
        outputRoot,
        story.screenshotRelativePath,
      ),
      treeRelativePath: story.treeRelativePath,
      png: story.png,
      sha256: story.sha256,
    })),
    contactSheets,
  };

  await Promise.all([
    writeJsonAtomic(
      path.join(outputRoot, "artifact-index.json"),
      artifactIndex,
    ),
    writeJsonAtomic(path.join(outputRoot, "verification.json"), verification),
    fs.writeFile(
      path.join(outputRoot, "index.html"),
      buildGalleryHtml({ manifest, verification, contactSheets }),
      "utf8",
    ),
    fs.writeFile(
      path.join(outputRoot, "README.md"),
      buildReadme({ manifest, verification, contactSheets }),
      "utf8",
    ),
  ]);

  return {
    verification,
    artifactIndex,
    contactSheets,
    paths: {
      gallery: path.join(outputRoot, "index.html"),
      readme: path.join(outputRoot, "README.md"),
      artifactIndex: path.join(outputRoot, "artifact-index.json"),
      verification: path.join(outputRoot, "verification.json"),
      contactSheets: contactRoot,
    },
  };
}
