import { isolatedChildEnv } from "./isolatedChildEnv.mjs";

export type ManagedDictionaryEnvOptions = {
  dictionaryArtifactDir?: string;
  localImportOutputRoot?: string;
  localImportWorkDir?: string;
  localImportAllowedRoots?: string[];
  enableLocalImport?: boolean;
};

function normalizeOptionalPath(value: string | undefined): string {
  return typeof value === "string" ? value.trim() : "";
}

function normalizeAllowedRoots(values: string[] | undefined): string[] {
  if (!values) {
    return [];
  }
  const seen = new Set<string>();
  const roots: string[] = [];
  for (const value of values) {
    const root = normalizeOptionalPath(value);
    if (!root || seen.has(root)) {
      continue;
    }
    seen.add(root);
    roots.push(root);
  }
  return roots;
}

export function buildManagedDictionaryEnv(
  baseEnv: NodeJS.ProcessEnv,
  options: ManagedDictionaryEnvOptions = {},
): NodeJS.ProcessEnv {
  const env = isolatedChildEnv(baseEnv);

  const dictionaryArtifactDir = normalizeOptionalPath(
    options.dictionaryArtifactDir,
  );
  if (dictionaryArtifactDir) {
    env.DICTIONARY_ARTIFACTS_DIR = dictionaryArtifactDir;
  }

  const localImportOutputRoot = normalizeOptionalPath(
    options.localImportOutputRoot,
  );
  if (localImportOutputRoot && !env.DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT) {
    env.DICTIONARY_LOCAL_IMPORT_OUTPUT_ROOT = localImportOutputRoot;
  }

  const localImportWorkDir = normalizeOptionalPath(options.localImportWorkDir);
  if (localImportWorkDir && !env.DICTIONARY_LOCAL_IMPORT_WORK_DIR) {
    env.DICTIONARY_LOCAL_IMPORT_WORK_DIR = localImportWorkDir;
  }

  if (options.enableLocalImport && !env.DICTIONARY_LOCAL_IMPORT_ENABLED) {
    env.DICTIONARY_LOCAL_IMPORT_ENABLED = "true";
  }

  const allowedRoots = normalizeAllowedRoots(options.localImportAllowedRoots);
  if (allowedRoots.length > 0 && !env.DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS) {
    env.DICTIONARY_LOCAL_IMPORT_ALLOWED_ROOTS = allowedRoots.join(",");
  }

  return env;
}
