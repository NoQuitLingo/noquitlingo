import { describe, expect, it, vi } from "vitest";
import { ClientReadCache } from "../clientReadCache";
import { createMemoryCacheStorage } from "../memoryStorage";
import { createCacheKey } from "../identity";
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
    ).not.toBe(key);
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
    expect((await reading).data?.id).toBe("epub:book@u8:0");
    restored.setScope("backend/account-b");
    const otherCached = vi.fn();
    await restored.read(resource, { onCached: otherCached });
    expect(otherCached).not.toHaveBeenCalled();
    restored.dispose();
  });
});
