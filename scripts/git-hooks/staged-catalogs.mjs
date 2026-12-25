import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import {
  flattenCatalog,
  pluralVariant,
} from "../../packages/i18n/scripts/catalog-utils.mjs";

const pkg = "packages/i18n";
const localeDir = `${pkg}/src/locales`;
export const isCatalogCopyFile = (file) =>
  /^packages\/i18n\/src\/locales\/[^/]+\/[^/]+\.json$/.test(file) ||
  file === `${pkg}/src/generated/message-keys.ts`;

function git(cwd, args, input) {
  return execFileSync("git", args, { cwd, input, maxBuffer: 64 * 1024 * 1024 });
}

function plain(key, value) {
  return !pluralVariant(key) && !/[{}<>]|\$t\(/.test(value);
}

// Catalog parity cannot detect an existing key removed or renamed in *every*
// language. Only plain additions and edits to plain text qualify as copy-only.
export function stagedCatalogContractChanged(cwd) {
  const raw = git(cwd, [
    "diff",
    "--cached",
    "--raw",
    "--no-abbrev",
    "--no-renames",
    "-z",
    "--",
    localeDir,
  ])
    .toString()
    .split("\0");
  const pairs = [];
  for (let i = 0; i < raw.length - 1; i += 2) {
    const [oldMode, newMode, oldId, newId, status] = raw[i].slice(1).split(" ");
    if (status !== "M" || oldMode !== "100644" || newMode !== oldMode)
      return true;
    pairs.push([oldId, newId]);
  }
  if (!pairs.length) return false;
  const ids = [...new Set(pairs.flat())];
  const blobs = git(cwd, ["cat-file", "--batch"], ids.join("\n") + "\n");
  const catalogs = new Map();
  let pos = 0;
  for (const id of ids) {
    const end = blobs.indexOf(10, pos);
    const [oid, type, size] = blobs.toString("ascii", pos, end).split(" ");
    if (oid !== id || type !== "blob")
      throw new Error(`Missing staged catalog blob: ${id}`);
    pos = end + 1;
    try {
      catalogs.set(
        id,
        flattenCatalog(
          JSON.parse(blobs.toString("utf8", pos, pos + Number(size))),
        ),
      );
    } catch {
      // Not safe to classify. The staged validator reports malformed catalogs.
      return true;
    }
    pos += Number(size) + 1;
  }
  return pairs.some(([oldId, newId]) => {
    const before = catalogs.get(oldId),
      after = catalogs.get(newId);
    for (const [key, value] of before) {
      if (!after.has(key) || (after.get(key) !== value && !plain(key, value)))
        return true;
    }
    for (const [key, value] of after) {
      if (before.get(key) !== value && !plain(key, value)) return true;
    }
    return false;
  });
}

// Run the real checkers on an index-only snapshot, including their allowlist
// and generated outputs. Unstaged translations must not make a broken index pass.
export function checkStagedCatalogs(cwd) {
  const directory = mkdtempSync(join(tmpdir(), "noquitlingo-staged-i18n-"));
  try {
    const paths = git(cwd, [
      "ls-files",
      "-z",
      "--",
      `${pkg}/scripts`,
      localeDir,
      `${pkg}/src/generated`,
      `${pkg}/src/catalogs.ts`,
      `${pkg}/src/catalogLoaders.ts`,
    ]);
    git(
      cwd,
      [
        "-c",
        "core.autocrlf=false",
        "checkout-index",
        `--prefix=${directory.replaceAll("\\", "/")}/`,
        "--ignore-skip-worktree-bits",
        "--stdin",
        "-z",
      ],
      paths,
    );
    for (const [script, ...args] of [
      ["check-catalogs.mjs"],
      ["generate-message-keys.mjs", "--check"],
      ["generate-catalog-registry.mjs", "--check"],
    ]) {
      execFileSync(
        process.execPath,
        [join(directory, pkg, "scripts", script), ...args],
        { cwd: directory, stdio: "inherit" },
      );
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(resolve(process.argv[1])).href
)
  checkStagedCatalogs(process.cwd());
