import { describe, expect, it } from "vitest";

import { projectPdfManifest } from "../clientCache/resources/pdfManifest";
import {
  normalizePdfLoadPolicy,
  PDF_TREE_MAX_DEPTH,
  PDF_TREE_MAX_NODES,
  type PdfPageTreeNode,
} from "./pdfLoadPolicy";

const treePolicy = () => ({
  version: 2,
  mode: "verified_tree_direct",
  page_count: 2,
  root: {
    ref: [2, 0],
    count: 2,
    kids: [
      {
        ref: [3, 0],
        count: 2,
        kids: [
          { ref: [4, 0], count: 1 },
          { ref: [5, 0], count: 1 },
        ],
      },
    ],
  },
});

describe("PDF load policy projection", () => {
  it("preserves flat v1 and nested v2 while stripping unknown fields", () => {
    const flat = { version: 1, mode: "verified_flat_direct", page_count: 2 };
    expect(normalizePdfLoadPolicy({ ...flat, secret: "private" }, 2)).toEqual(
      flat,
    );
    const tree = treePolicy();
    expect(
      normalizePdfLoadPolicy(
        {
          ...tree,
          secret: "private",
          root: {
            ...tree.root,
            content: "private text",
          },
        },
        2,
      ),
    ).toEqual(tree);
  });

  it.each([
    (p: ReturnType<typeof treePolicy>) => ({ ...p, version: true }),
    (p: ReturnType<typeof treePolicy>) => ({ ...p, mode: "unknown" }),
    (p: ReturnType<typeof treePolicy>) => ({ ...p, page_count: 3 }),
    (p: ReturnType<typeof treePolicy>) => ({
      ...p,
      root: { ref: [2, 0], count: 2 },
    }),
    (p: ReturnType<typeof treePolicy>) => ({
      ...p,
      root: { ...p.root, kids: [] },
    }),
    (p: ReturnType<typeof treePolicy>) => ({
      ...p,
      root: { ...p.root, count: 1 },
    }),
    (p: ReturnType<typeof treePolicy>) => ({
      ...p,
      root: { ...p.root, ref: [2, -1] },
    }),
    (p: ReturnType<typeof treePolicy>) => ({
      ...p,
      root: { ...p.root, ref: [2 ** 31, 0] },
    }),
    (p: ReturnType<typeof treePolicy>) => ({
      ...p,
      root: { ...p.root, ref: [2.5, 0] },
    }),
  ])(
    "omits malformed evidence instead of preventing ordinary loading",
    (change) => {
      expect(normalizePdfLoadPolicy(change(treePolicy()), 2)).toBeNull();
    },
  );

  it("rejects duplicate references and cyclic objects", () => {
    const policy = treePolicy();
    policy.root.kids[0].kids[1].ref = [4, 0];
    expect(normalizePdfLoadPolicy(policy, 2)).toBeNull();
    const root: Record<string, unknown> = { ref: [2, 0], count: 2 };
    root.kids = [root];
    expect(normalizePdfLoadPolicy({ ...treePolicy(), root }, 2)).toBeNull();
  });

  it("bounds depth and total nodes, allowing the exact depth limit", () => {
    let root: PdfPageTreeNode = { ref: [1, 0], count: 1 };
    for (let i = 1; i <= PDF_TREE_MAX_DEPTH; i++) {
      root = { ref: [i + 1, 0], count: 1, kids: [root] };
    }
    const policy = { ...treePolicy(), page_count: 1, root };
    expect(normalizePdfLoadPolicy(policy, 1)).toEqual(policy);
    expect(
      normalizePdfLoadPolicy(
        {
          ...policy,
          root: {
            ref: [100, 0],
            count: 1,
            kids: [root],
          },
        },
        1,
      ),
    ).toBeNull();
    expect(
      normalizePdfLoadPolicy(
        {
          ...treePolicy(),
          page_count: PDF_TREE_MAX_NODES,
          root: {
            ref: [1, 0],
            count: PDF_TREE_MAX_NODES,
            kids: Array.from({ length: PDF_TREE_MAX_NODES }, (_, i) => ({
              ref: [i + 2, 0],
              count: 1,
            })),
          },
        },
        PDF_TREE_MAX_NODES,
      ),
    ).toBeNull();
  });

  it("survives the actual revision-bound manifest cache/bridge projection", () => {
    const sourceId = "pdf:book:0";
    const policy = treePolicy();
    const manifest = projectPdfManifest(
      {
        id: sourceId,
        source_type: "pdf",
        title: "Book",
        metadata: {
          document_revision: `sha256:${"a".repeat(64)}`,
          document_asset_path: "document",
          page_count: 2,
          page_refs: [0, 1].map((index) => ({
            index,
            asset_path: `pages/${index}`,
          })),
          pdf_load_policy: policy,
        },
      },
      sourceId,
    );
    expect(manifest.metadata.pdf_load_policy).toEqual(policy);
    expect(
      projectPdfManifest(JSON.parse(JSON.stringify(manifest)), sourceId)
        .metadata.pdf_load_policy,
    ).toEqual(policy);
  });
});
