import { describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientReadCache";
import { createMemoryCacheStorage } from "../memoryStorage";
import { createCacheKey } from "../identity";
import { createReadingNavigationIntent } from "../readingNavigationIntent";
import {
  projectReadingCore,
  readingCoreResource,
  type ReadingCoreOptions,
} from "./readingCore";

const options: ReadingCoreOptions = {
  sourceId: "epub:book@u7:0",
  includeSentences: true,
  locale: "en-US",
};
function bundle() {
  return {
    requested_source_id: options.sourceId,
    id: "epub:book@u8:0",
    source_type: "epub",
    core_revision: "a".repeat(64),
    title: "Chapter",
    full_text: "One. Two.",
    sentence_count: 2,
    blocks: [
      {
        type: "paragraph",
        text: "One. Two.",
        sentences: ["One.", "Two."],
        block_id: "b1",
        list_kind: "ordered",
        list_index: -2,
        sentence_spans: [
          { start: 0, end: 4 },
          { start: 5, end: 9 },
        ],
        inline_spans: [
          {
            kind: "strong",
            start: 0,
            end: 3,
            attributes: { title: "One", access_token: "private" },
          },
        ],
        provider_job: "private",
      },
    ],
    sentences: [
      {
        index: 0,
        text: "One.",
        block_id: "b1",
        block_sentence_index: 0,
        anchor_id: "b1:s0",
      },
      { index: 1, text: "Two.", block_id: "b1", block_sentence_index: 1 },
    ],
    metadata: {
      artifact_key: "a".repeat(64),
      filename: "book.epub",
      content_profile: "prose",
      progress_unit: "sentence",
      document_path: "Text/chapter.xhtml",
      unit_model_version: 8,
      toc: [
        {
          title: "Chapter",
          href: "Text/chapter.xhtml#start",
          source_id: "epub:book@u8:0",
          children: [],
          provider_job: "private",
        },
      ],
      document_spans: [
        {
          document_path: "Text/chapter.xhtml",
          logical_start: 0,
          logical_end: 2,
          physical_start: 0,
          physical_end: 2,
          previous_sentence_anchor_pairs: [[0, 1]],
          secret: "private",
        },
      ],
      capabilities: {
        has_text: true,
        supports_sentence_study: true,
        provider: "private",
      },
      resume_anchor: { kind: "sentence", index: 1 },
      job_status: "running",
    },
    study_highlights: ["private"],
    unclear_sentences: [{ sentence_index: 1 }],
    collocation_bootstrap: { entries: ["private"] },
  };
}

describe("Reading content representation", () => {
  it("retains source typography including zero through the portable content cache", () => {
    const original = bundle();
    const core = projectReadingCore(
      {
        ...original,
        blocks: [
          {
            ...original.blocks[0],
            first_line_indent_em: 0,
            text_align: "justify",
          },
          {
            type: "heading",
            text: "I",
            first_line_indent_em: 1.2,
            text_align: "center",
          },
        ],
      },
      options,
    );
    expect(core.blocks[0]).toMatchObject({
      first_line_indent_em: 0,
      text_align: "justify",
      text: "One. Two.",
    });
    expect(core.blocks[1]).toMatchObject({
      first_line_indent_em: 1.2,
      text_align: "center",
      text: "I",
    });
    expect(core.blocks[0].sentence_spans).toEqual(
      original.blocks[0].sentence_spans,
    );
    expect(() =>
      projectReadingCore(
        {
          ...original,
          blocks: [{ ...original.blocks[0], first_line_indent_em: -1 }],
        },
        options,
      ),
    ).toThrow();
  });

  it("keeps delivery out of identity and leaves stored conditional reads unchanged", async () => {
    const edgeRequest = vi.fn();
    const request = vi.fn(
      async (_path: string, _init: unknown) =>
        new Response(null, { status: 304 }),
    );
    const base = readingCoreResource(request, options);
    const delivered = readingCoreResource(request, {
      ...options,
      delivery: { edgeRequest },
    });
    expect(createCacheKey(delivered)).toBe(createCacheKey(base));
    expect(delivered.parameters).toEqual(base.parameters);
    await expect(
      delivered.fetch({
        signal: new AbortController().signal,
        validators: { etag: 'W/"reading-core-v1-old"' },
      }),
    ).resolves.toMatchObject({ status: "not-modified" });
    expect(request.mock.calls[0][1]).toMatchObject({
      headers: { "If-None-Match": 'W/"reading-core-v1-old"' },
    });
    expect(edgeRequest).not.toHaveBeenCalled();
  });

  function navigation(cache: ClientReadCache) {
    return createReadingNavigationIntent({
      cache,
      previousSourceId: "epub:book@u7:9",
      previousRevision: "b".repeat(64),
      nextSourceId: options.sourceId,
      targetSourceId: options.sourceId,
      isCurrent: () => true,
    })!;
  }
  const requestParams = (path: string) =>
    new URL(path, "https://reading.test").searchParams;

  it("adds intent only to the first real request, never cache identity or stored data", async () => {
    const storage = createMemoryCacheStorage();
    const cache = new ClientReadCache(storage);
    cache.setScope("account-a");
    try {
      const intent = navigation(cache);
      const take = vi.spyOn(intent, "take");
      const request = vi.fn(async (_path: string) => Response.json(bundle()));
      const plain = readingCoreResource(request, options);
      const resource = readingCoreResource(request, {
        ...options,
        navigationIntent: intent,
      });
      expect(createCacheKey(resource)).toBe(createCacheKey(plain));
      expect(resource.validate(projectReadingCore(bundle(), options))).toBe(
        true,
      );
      expect(take).not.toHaveBeenCalled();
      await cache.read(resource);
      expect(
        requestParams(request.mock.calls[0][0]).get(
          "navigation_from_source_id",
        ),
      ).toBe("epub:book@u7:9");
      expect(
        requestParams(request.mock.calls[0][0]).get("navigation_from_revision"),
      ).toBe("b".repeat(64));
      await vi.waitFor(async () =>
        expect((await storage.usage()).entries).toBe(1),
      );
      const stored = await storage.read(
        "account-a",
        createCacheKey(resource),
        Date.now(),
      );
      expect(JSON.stringify(stored.entry)).not.toContain("navigation_from");
      await cache.read(resource);
      expect(request).toHaveBeenCalledTimes(1);
      await resource.fetch({
        signal: new AbortController().signal,
        validators: {},
      });
      expect(request.mock.calls[1][0]).toBe(
        `/api/content/reading/core?${new URLSearchParams({ source_id: options.sourceId, include_sentences: "true" })}`,
      );
    } finally {
      cache.dispose();
    }
  });

  it.each([
    { etag: '"v1"' },
    { lastModified: "Tue, 01 Sep 2026 00:00:00 GMT" },
  ])(
    "retires intent on a conditional request (%j), including a later unconditional fetch",
    async (validators) => {
      const cache = new ClientReadCache(createMemoryCacheStorage());
      cache.setScope("account-a");
      try {
        const intent = navigation(cache);
        const take = vi.spyOn(intent, "take");
        const request = vi.fn(async (_path: string) => Response.json(bundle()));
        const resource = readingCoreResource(request, {
          ...options,
          navigationIntent: intent,
        });
        await resource.fetch({
          signal: new AbortController().signal,
          validators,
        });
        expect(take).not.toHaveBeenCalled();
        await resource.fetch({
          signal: new AbortController().signal,
          validators: {},
        });
        expect(
          request.mock.calls.every(
            ([path]) => !path.includes("navigation_from"),
          ),
        ).toBe(true);
      } finally {
        cache.dispose();
      }
    },
  );

  it("keeps negotiated 304 repair on one hint-free old server route", async () => {
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope("account-a");
    const edgeRequest = vi.fn();
    const request = vi
      .fn(
        async (
          _path: string,
          _init: Parameters<import("./navigation").NavigationRequest>[1],
        ) => Response.json(bundle()),
      )
      .mockResolvedValueOnce(new Response(null, { status: 304 }));
    try {
      const resource = readingCoreResource(request, {
        ...options,
        delivery: { edgeRequest },
        navigationIntent: navigation(cache),
      });
      expect((await cache.read(resource)).data.title).toBe("Chapter");
      expect(request).toHaveBeenCalledTimes(2);
      expect(request.mock.calls[0][0]).toContain("navigation_from_source_id");
      expect(request.mock.calls[0][1].headers).toEqual({
        "X-NoQuitLingo-Accept-Delivery": "v3",
      });
      expect(request.mock.calls[1][0]).not.toContain("navigation_from");
      expect(request.mock.calls[1][1].headers).toEqual({});
      expect(request.mock.calls[0][1].signal).toBe(
        request.mock.calls[1][1].signal,
      );
      expect(edgeRequest).not.toHaveBeenCalled();
    } finally {
      cache.dispose();
    }
  });

  it("does not repeat navigation evidence on the cache's 304-without-entity retry", async () => {
    const cache = new ClientReadCache(createMemoryCacheStorage());
    cache.setScope("account-a");
    try {
      const request = vi
        .fn(async (_path: string) => Response.json(bundle()))
        .mockResolvedValueOnce(new Response(null, { status: 304 }));
      const resource = readingCoreResource(request, {
        ...options,
        navigationIntent: navigation(cache),
      });
      expect((await cache.read(resource)).data.title).toBe("Chapter");
      expect(request).toHaveBeenCalledTimes(2);
      expect(
        requestParams(request.mock.calls[0][0]).has(
          "navigation_from_source_id",
        ),
      ).toBe(true);
      expect(
        requestParams(request.mock.calls[1][0]).has(
          "navigation_from_source_id",
        ),
      ).toBe(false);
    } finally {
      cache.dispose();
    }
  });

  it("preserves the canonical alias, prose, TOC, spans and anchors without user or provider state", () => {
    const core = projectReadingCore(bundle(), options);
    expect(core.id).toBe("epub:book@u8:0");
    expect(core.sentences?.[0]).toMatchObject({
      block_id: "b1",
      block_sentence_index: 0,
      anchor_id: "b1:s0",
    });
    expect(core.blocks[0]).toMatchObject({
      list_kind: "ordered",
      list_index: -2,
      sentence_spans: [
        { start: 0, end: 4 },
        { start: 5, end: 9 },
      ],
    });
    expect(core.metadata.toc).toEqual([
      {
        title: "Chapter",
        source_id: "epub:book@u8:0",
        href: "Text/chapter.xhtml#start",
        children: [],
      },
    ]);
    expect(core.metadata.document_spans).toEqual([
      {
        document_path: "Text/chapter.xhtml",
        physical_start: 0,
        physical_end: 2,
        logical_start: 0,
        logical_end: 2,
      },
    ]);
    expect(JSON.stringify(core)).not.toMatch(
      /private|resume_anchor|job_status|previous_sentence_anchor_pairs/,
    );
    const resource = readingCoreResource(vi.fn(), options);
    expect(resource.validate(core)).toBe(true);
    expect(
      resource.validate({
        ...core,
        metadata: {
          ...core.metadata,
          resume_anchor: { kind: "sentence", index: 1 },
        },
      }),
    ).toBe(false);
  });
  it("rejects wrong request bindings, artifact attestations and malformed coordinates", () => {
    for (const bad of [
      { ...bundle(), requested_source_id: "epub:another:0" },
      { ...bundle(), source_type: "plain_text" },
      { ...bundle(), core_revision: "b".repeat(64) },
      { ...bundle(), sentences: [{ index: 1, text: "One." }] },
      { ...bundle(), sentence_count: 3 },
      {
        ...bundle(),
        blocks: [
          {
            type: "paragraph",
            text: "x",
            inline_spans: [{ kind: "strong", start: 0, end: 2 }],
          },
        ],
      },
      { ...bundle(), blocks: [{ type: "audio_segment" }] },
    ])
      expect(() => projectReadingCore(bad, options)).toThrow();
  });
  it("retains only portable image resources and unsigned link attributes", () => {
    const raw = bundle();
    const core = projectReadingCore(
      {
        ...raw,
        blocks: [
          { type: "image", image_path: "Images/panel.png", page_index: 0 },
          ...[
            "file:///C:/private.png",
            "C:\\private.png",
            "/private.png",
            "https://cdn.test/image?access_token=secret",
            "image.png?media_token=secret",
          ].map((image_path) => ({ type: "image", image_path })),
          {
            type: "paragraph",
            text: "Link",
            inline_spans: [
              {
                kind: "link",
                start: 0,
                end: 4,
                attributes: { href: "https://public.test/guide" },
              },
              {
                kind: "link",
                start: 0,
                end: 4,
                attributes: { href: "https://private.test/?token=secret" },
              },
            ],
          },
        ],
        metadata: { ...raw.metadata, filename: "C:/private/book.epub" },
      },
      options,
    );
    expect(core.blocks[0].image_path).toBe("Images/panel.png");
    expect(core.blocks.slice(1, 6).every((block) => !block.image_path)).toBe(
      true,
    );
    expect(core.blocks[6].inline_spans?.map((span) => span.attributes)).toEqual(
      [{ href: "https://public.test/guide" }, {}],
    );
    expect(core.metadata.filename).toBeUndefined();
  });
  it("keeps only advertised original hints for this EPUB's image blocks and core revision", async () => {
    const raw = bundle();
    const url = `/api/content/delivery/image/42/images/${"c".repeat(64)}?revision=${raw.core_revision}`;
    const input = {
      ...raw,
      blocks: [
        {
          type: "image",
          image_path: "Images/current.jpg",
          block_id: "image-1",
          page_index: 0,
        },
        {
          type: "paragraph",
          image_path: "Images/not-an-image.jpg",
          text: "Text",
        },
        { type: "image", image_path: "Images/large.jpg" },
      ],
      metadata: {
        ...raw.metadata,
        image_delivery_urls: {
          "Images/current.jpg": url,
          "Images/not-an-image.jpg": url,
          "Images/archived.jpg": url,
          "Images/large.jpg": `${url}&provider=private`,
        },
      },
    };
    const core = projectReadingCore(input, options);
    expect(core.metadata.image_delivery_urls).toEqual({
      "Images/current.jpg": url,
    });
    expect(core.blocks[0]).toMatchObject({
      block_id: "image-1",
      image_path: "Images/current.jpg",
      page_index: 0,
    });
    expect(core.blocks[2].image_path).toBe("Images/large.jpg");
    const resource = readingCoreResource(
      async () => Response.json(input),
      options,
    );
    const key = createCacheKey(resource);
    expect(resource.validate(core)).toBe(true);
    expect(
      (
        await resource.fetch({
          signal: new AbortController().signal,
          validators: {},
        })
      ).status,
    ).toBe("modified");
    expect(createCacheKey(resource)).toBe(key);
    expect(key).toBe(createCacheKey(readingCoreResource(vi.fn(), options)));
    expect(resource.representation).toBe("reading-core-v1");
    expect(JSON.stringify(core)).not.toMatch(/archived|provider/);
  });

  it("preserves byte-identical old Reading projections when hints are absent, malformed, or unsupported", () => {
    const raw = bundle();
    const legacy = JSON.stringify(projectReadingCore(raw, options));
    for (const image_delivery_urls of [
      undefined,
      null,
      [],
      "private",
      {},
      { "Images/archive.jpg": "/api/content/delivery/image/42/pages/0" },
    ]) {
      expect(
        JSON.stringify(
          projectReadingCore(
            { ...raw, metadata: { ...raw.metadata, image_delivery_urls } },
            options,
          ),
        ),
      ).toBe(legacy);
    }
    const input = {
      ...raw,
      blocks: [{ type: "image", image_path: "Images/current.jpg" }],
    };
    const projected = projectReadingCore(input, options);
    const resource = readingCoreResource(vi.fn(), options);
    for (const url of [
      `/api/content/delivery/image/42/images/${"c".repeat(64)}?revision=${"d".repeat(64)}`,
      `/api/content/delivery/image/42/images/${"c".repeat(64)}?revision=${raw.core_revision}&token=private`,
      "https://provider.test/private?sig=secret",
    ]) {
      const metadata = {
        ...input.metadata,
        image_delivery_urls: { "Images/current.jpg": url },
      };
      expect(projectReadingCore({ ...input, metadata }, options)).toEqual(
        projected,
      );
      expect(
        resource.validate({
          ...projected,
          metadata: {
            ...projected.metadata,
            image_delivery_urls: metadata.image_delivery_urls,
          },
        }),
      ).toBe(false);
    }
    const plain = {
      ...input,
      source_type: "plain_text",
      requested_source_id: "plain_text:book:0",
      id: "plain_text:book:0",
      metadata: {
        ...input.metadata,
        image_delivery_urls: {
          "Images/current.jpg": `/api/content/delivery/image/42/images/${"c".repeat(64)}?revision=${raw.core_revision}`,
        },
      },
    };
    expect(
      projectReadingCore(plain, { ...options, sourceId: "plain_text:book:0" })
        .metadata,
    ).not.toHaveProperty("image_delivery_urls");
  });

  it("keeps request variants separate and omits the redundant flat sentences in blocks-only mode", () => {
    const without = { ...options, includeSentences: false };
    const core = projectReadingCore(bundle(), without);
    expect(core.sentences).toBeUndefined();
    expect(core.blocks[0].sentences).toEqual(["One.", "Two."]);
    const key = createCacheKey(readingCoreResource(vi.fn(), options));
    expect(createCacheKey(readingCoreResource(vi.fn(), without))).not.toBe(key);
    expect(
      createCacheKey(
        readingCoreResource(vi.fn(), { ...options, locale: "zh-CN" }),
      ),
    ).toBe(key);
  });
  it("restores before a held conditional response after restart, and isolates another account", async () => {
    const storage = createMemoryCacheStorage();
    const first = new ClientReadCache(storage);
    first.setScope("backend/account-a");
    const request = vi
      .fn()
      .mockImplementation(async () =>
        Response.json(bundle(), { headers: { ETag: '"reading-v1"' } }),
      );
    const resource = readingCoreResource(request, options);
    await first.read(resource);
    first.dispose();
    const restored = new ClientReadCache(storage);
    restored.setScope("backend/account-a");
    let release!: (value: Response) => void;
    request.mockImplementationOnce(
      () =>
        new Promise<Response>((resolve) => {
          release = resolve;
        }),
    );
    const onCached = vi.fn();
    const reading = restored.read(resource, { force: true, onCached });
    await vi.waitFor(() => expect(onCached).toHaveBeenCalledTimes(1));
    expect(onCached.mock.calls[0][0].data.title).toBe("Chapter");
    await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(2));
    expect(request.mock.calls[1][0]).toContain("/api/content/reading/core?");
    expect(request.mock.calls[1][1].headers).toEqual({
      "If-None-Match": '"reading-v1"',
    });
    release(new Response(null, { status: 304 }));
    const confirmed = (await reading).data;
    expect(confirmed.id).toBe("epub:book@u8:0");
    expect(confirmed.metadata.language_revision).toBe(confirmed.core_revision);
    expect(confirmed.metadata.content_language).toBe(
      onCached.mock.calls[0][0].data.metadata.content_language,
    );
    restored.setScope("backend/account-b");
    const otherCached = vi.fn();
    await restored.read(resource, { onCached: otherCached });
    expect(otherCached).not.toHaveBeenCalled();
    restored.dispose();
  });
});
