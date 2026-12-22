import type { components } from "@noquitlingo/api";

export type PdfPageTreeNode = components["schemas"]["PdfPageTreeNode"];
export type PdfLoadPolicy =
  | components["schemas"]["PdfVerifiedFlatLoadPolicy"]
  | components["schemas"]["PdfVerifiedTreeLoadPolicy"];

// Mirror the backend proof and PDF.js worker admission bounds.
export const PDF_TREE_MAX_NODES = 4096;
export const PDF_TREE_MAX_DEPTH = 16;
export const PDF_TREE_MAX_POLICY_BYTES = 256 * 1024;

const record = (value: unknown): Record<string, unknown> | null =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** Optional evidence fails closed to ordinary PDF.js, not an unreadable book.
 * Project fixed fields so cached/bridged proofs cannot carry arbitrary metadata. */
export function normalizePdfLoadPolicy(
  value: unknown,
  pageCount: number,
): PdfLoadPolicy | null {
  const policy = record(value);
  if (
    !policy ||
    !Number.isSafeInteger(pageCount) ||
    pageCount <= 0 ||
    policy.page_count !== pageCount
  )
    return null;
  if (policy.version === 1 && policy.mode === "verified_flat_direct") {
    return { version: 1, mode: "verified_flat_direct", page_count: pageCount };
  }
  if (
    policy.version !== 2 ||
    policy.mode !== "verified_tree_direct" ||
    pageCount > PDF_TREE_MAX_NODES
  )
    return null;

  const seen = new Set<string>();
  const visit = (input: unknown, depth: number): PdfPageTreeNode => {
    const node = record(input);
    if (!node || depth > PDF_TREE_MAX_DEPTH || seen.size >= PDF_TREE_MAX_NODES)
      throw new Error("PDF tree budget exceeded");
    const ref = node.ref;
    const count = node.count;
    if (
      !Array.isArray(ref) ||
      ref.length !== 2 ||
      !Number.isSafeInteger(ref[0]) ||
      ref[0] < 1 ||
      ref[0] > 2 ** 31 - 1 ||
      !Number.isSafeInteger(ref[1]) ||
      ref[1] < 0 ||
      ref[1] > 65535 ||
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count < 1 ||
      count > pageCount
    )
      throw new Error("Invalid PDF tree node");
    const key = `${ref[0]}:${ref[1]}`;
    if (seen.has(key)) throw new Error("Duplicate PDF tree reference");
    seen.add(key);
    const result: PdfPageTreeNode = { ref: [ref[0], ref[1]], count };
    if (node.kids != null) {
      if (
        !Array.isArray(node.kids) ||
        !node.kids.length ||
        node.kids.length > PDF_TREE_MAX_NODES
      )
        throw new Error("Invalid PDF tree children");
      result.kids = node.kids.map((kid) => visit(kid, depth + 1));
      if (result.kids.reduce((sum, kid) => sum + kid.count, 0) !== count)
        throw new Error("PDF subtree count mismatch");
    } else if (count !== 1) throw new Error("Invalid PDF leaf count");
    return result;
  };
  try {
    const root = visit(policy.root, 0);
    if (!root.kids || root.count !== pageCount) return null;
    const result: PdfLoadPolicy = {
      version: 2,
      mode: "verified_tree_direct",
      page_count: pageCount,
      root,
    };
    // Canonical proof fields are ASCII (numbers and fixed keys).
    return JSON.stringify(result).length <= PDF_TREE_MAX_POLICY_BYTES
      ? result
      : null;
  } catch {
    return null;
  }
}
