import { PACKAGE_ROOT, validateTokenRoot } from "./token-utils.mjs";

try {
  await validateTokenRoot(PACKAGE_ROOT);
  console.log("ui-tokens validation passed");
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
