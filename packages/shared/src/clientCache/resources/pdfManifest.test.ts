import { describe, expect, it, vi } from "vitest";
import { pdfManifestResource, projectPdfManifest } from "./pdfManifest";
import { createCacheKey } from "../identity";
import { retainedManifestHeaders } from "../../hooks/testing/retainedManifest";

const revision = `sha256:${"a".repeat(64)}`;
const sourceId = "pdf:opaque-source-token:0";
const hint = `/api/content/delivery/pdf/17?${new URLSearchParams({ revision })}`;
const bundle = (delivery?: unknown) => ({
  id: sourceId,
  source_type: "pdf",
  title: "Book",
  metadata: {
    document_revision: revision,
    document_asset_path: "document",
    page_count: 1,
    page_refs: [{ index: 0, asset_path: "pages/0" }],
    ...(delivery !== undefined ? { document_delivery_url: delivery } : {}),
    capability: "never-persist",
    provider_url: "https://private.test",
  },
});

describe("PDF manifest delivery hint", () => {
  it("acquires a retained locale-independent manifest at the fenced local-content seam", async () => {
    const request = vi.fn(async () =>
      Response.json(bundle(hint), {
        headers: retainedManifestHeaders(sourceId, revision),
      }),
    );
    const signal = new AbortController().signal;
    const resource = pdfManifestResource(request, sourceId, "en-US");
    expect(
      createCacheKey(pdfManifestResource(request, sourceId, "zh-CN")),
    ).toBe(createCacheKey(resource));
    const result = await resource.fetch({ signal, validators: {} });
    expect(result).toMatchObject({
      status: "modified",
      retention: { revision },
      data: { metadata: { document_delivery_url: hint } },
    });
    expect(request).toHaveBeenCalledWith(
      `/api/content/local-manifest?${new URLSearchParams({ source_id: sourceId })}`,
      expect.objectContaining({ signal: expect.any(AbortSignal) }),
    );
  });
  it("retains only the token-free numeric route, independently of the opaque source token", () => {
    const result = projectPdfManifest(bundle(hint), sourceId);
    expect(result.metadata.document_delivery_url).toBe(hint);
    expect(JSON.stringify(result)).not.toContain("never-persist");
    expect(JSON.stringify(result)).not.toContain("private.test");
    const resource = pdfManifestResource(vi.fn(), sourceId, "en-US");
    expect(resource.validate(result)).toBe(true);
    expect(
      resource.validate({ ...result, read: { capability: "grant" } }),
    ).toBe(false);
  });

  it.each([
    undefined,
    null,
    "",
    "https://edge.test/v1/read",
    `${hint}&token=secret`,
    `${hint}&validator=${"b".repeat(64)}`,
    `${hint}#fragment`,
    `${hint}&revision=${revision}`,
    hint.replace("/17?", "/017?"),
    hint.replace("/17?", "/2147483648?"),
    hint.replace("%3A", ":"),
    hint.replace("a".repeat(64), "c".repeat(64)),
    { capability: "grant" },
  ])("omits an absent/unsafe/mismatched optional hint (%s)", (input) => {
    const projected = projectPdfManifest(bundle(input), sourceId);
    expect(projected.metadata.document_delivery_url).toBeUndefined();
    expect(projected).toEqual(projectPdfManifest(bundle(), sourceId));
  });

  it("does not change resource identity or validators when a hint is present", async () => {
    const request = vi.fn().mockResolvedValue(
      new Response(JSON.stringify(bundle(hint)), {
        headers: {
          "Content-Type": "application/json",
          ETag: '"manifest"',
          "Cache-Control": "private, no-store",
        },
      }),
    );
    const resource = pdfManifestResource(request, sourceId, "en-US");
    const result = await resource.fetch({
      signal: new AbortController().signal,
      validators: {},
    });
    expect(resource).toMatchObject({
      domain: "visual-content",
      representation: "pdf-manifest-v1",
      id: sourceId,
      parameters: {},
    });
    expect(result).toMatchObject({
      data: { metadata: { document_delivery_url: hint } },
    });
    expect(request).toHaveBeenCalledOnce();
    expect(result).toMatchObject({ cacheable: false });
    expect(JSON.stringify(result)).not.toContain("never-persist");
  });
});
