import {
  loadTokenModel,
  PACKAGE_ROOT,
  validateTokenRoot,
  writeGeneratedFiles,
} from "./token-utils.mjs";

await validateTokenRoot(PACKAGE_ROOT);
const model = await loadTokenModel(PACKAGE_ROOT);
await writeGeneratedFiles(model);
console.log("ui-tokens generated outputs updated");
