import { expect, it, vi } from "vitest";
import { createCacheKey } from "../identity";
import { comicManifestResource, projectComicManifest } from "./comicManifest";

const source = "comic:book:0";
const revision = `sha256:${"a".repeat(64)}`;
const url = (page = 0, selectedRevision = revision) =>
  `/api/content/delivery/image/42/pages/${page}?${new URLSearchParams({ revision: selectedRevision })}`;
const legacy = () => ({
  id: source,
  source_type: "comic",
  title: "Book",
  metadata: {
    document_revision: revision,
    page_count: 2,
    reading_direction: "ltr",
    page_refs: [
      { index: 0, asset_path: "pages/0", width: 640, height: 800 },
      { index: 1, asset_path: "pages/1" },
    ],
  },
});

it("retains only exact-revision original hints matching current logical page refs", async () => {
  const raw = legacy();
  const input = {
    ...raw,
    metadata: {
      ...raw.metadata,
      provider: "private",
      archive_path: "private.cbz",
      image_delivery_urls: {
        "pages/0": url(),
        "pages/1": `${url(1)}&token=private`,
        "pages/2": url(2),
        "archive/hidden.jpg": url(),
      },
    },
  };
  const projected = projectComicManifest(input, source);
  expect(projected).toEqual({
    ...raw,
    metadata: { ...raw.metadata, image_delivery_urls: { "pages/0": url() } },
  });
  const request = vi.fn(async () => Response.json(input));
  const resource = comicManifestResource(request, source, "en-US");
  expect(resource.validate(projected)).toBe(true);
  expect(resource.representation).toBe("comic-manifest-v1");
  expect(resource.id).toBe(source);
  expect(resource.parameters).toEqual({ locale: "en-US" });
  const key = createCacheKey(resource);
  const result = await resource.fetch({
    signal: new AbortController().signal,
    validators: {},
  });
  expect(result).toMatchObject({ status: "modified", data: projected });
  expect(createCacheKey(resource)).toBe(key);
  expect(JSON.stringify(projected)).not.toMatch(
    /private|archive|provider|token/,
  );
});

it("preserves byte-equivalent legacy Comic projections and keys without eligible hints", () => {
  const raw = legacy();
  expect(JSON.stringify(projectComicManifest(raw, source))).toBe(
    JSON.stringify(raw),
  );
  const resource = comicManifestResource(vi.fn(), source, "en-US");
  expect(resource.validate(raw)).toBe(true);
  const key = createCacheKey(resource);
  for (const image_delivery_urls of [
    undefined,
    null,
    [],
    42,
    "private",
    {},
    {
      "pages/0": url(1),
      "pages/1": url(1, `sha256:${"b".repeat(64)}`),
    },
    { "pages/0": `https://backend.test${url()}` },
    { "pages/0": { url: url() } },
    {
      "pages/0": `/api/content/delivery/image/42/images/${"c".repeat(64)}?revision=${"a".repeat(64)}`,
    },
  ]) {
    expect(
      JSON.stringify(
        projectComicManifest(
          { ...raw, metadata: { ...raw.metadata, image_delivery_urls } },
          source,
        ),
      ),
    ).toBe(JSON.stringify(raw));
    expect(createCacheKey(resource)).toBe(key);
  }
});

it("rejects poisoned persisted hints while preserving every legacy page and ID", () => {
  const raw = legacy();
  const resource = comicManifestResource(vi.fn(), source, "en-US");
  for (const uri of [
    `${url()}&provider=private`,
    `${url()}&revision=${encodeURIComponent(revision)}`,
    url().replace("/pages/0", "/pages%2F0"),
    "https://provider.test/image?sig=private",
  ]) {
    const input = {
      ...raw,
      metadata: { ...raw.metadata, image_delivery_urls: { "pages/0": uri } },
    };
    expect(projectComicManifest(input, source)).toEqual(raw);
    expect(resource.validate(input)).toBe(false);
  }
  expect(() =>
    projectComicManifest({ ...raw, id: "comic:other:0" }, source),
  ).toThrow();
  expect(() =>
    projectComicManifest(
      {
        ...raw,
        metadata: {
          ...raw.metadata,
          page_refs: [
            { index: 0, asset_path: "archive/secret.jpg" },
            raw.metadata.page_refs[1],
          ],
        },
      },
      source,
    ),
  ).toThrow();
});
