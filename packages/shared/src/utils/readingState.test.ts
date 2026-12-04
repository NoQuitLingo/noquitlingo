import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReadingCore } from "../clientCache/resources/readingCore";
import {
  combineReadingCoreState,
  projectReadingState,
  readingStateMatchesCore,
  readReadingState,
} from "./readingState";

const sourceId = "epub:book@u7:0";
const core: ReadingCore = {
  requested_source_id: sourceId,
  id: "epub:book@u8:0",
  source_type: "epub",
  core_revision: "a".repeat(64),
  title: "Chapter",
  full_text: "One. Two.",
  sentence_count: 2,
  blocks: [],
  metadata: { artifact_key: "a".repeat(64), filename: "book.epub" },
};
function body() {
  return {
    requested_source_id: sourceId,
    id: core.id,
    source_type: "epub",
    core_revision: core.core_revision,
    study_highlights: ["one"],
    unclear_sentences: [
      { sentence_index: 1, max_simplify_stage: 2, provider_payload: "private" },
    ],
    metadata: {
      resume_anchor: { kind: "sentence", index: 0 },
      resume_progress_current: 1,
      resume_progress_total: 2,
      filename: "private",
    },
    reader_bootstrap: {
      schema_version: 1,
      revisions: { core: core.core_revision, study: "content:1" },
      navigation: {
        previous: null,
        next: { source_id: "epub:book@u8:1", title: "Next", token: "private" },
      },
      lookup: { count: 1, capped: false },
    },
    full_text: "private body must not be repeated in live state",
    provider_job: "private",
  };
}
afterEach(() => vi.useRealTimers());

describe("Reading live state", () => {
  it("projects only live decorations and pairs both request and canonical revision", () => {
    const state = projectReadingState(body(), sourceId);
    expect(readingStateMatchesCore(core, state)).toBe(true);
    expect(JSON.stringify(state)).not.toContain("private");
    expect(state.reader_bootstrap.navigation.next?.title).toBe("Next");
    expect(state.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 0,
    });
    for (const changed of [
      { ...state, id: "epub:book@u8:1" },
      { ...state, core_revision: "b".repeat(64) },
      { ...state, requested_source_id: "epub:book@u6:0" },
    ]) {
      expect(readingStateMatchesCore(core, changed)).toBe(false);
      expect(() => combineReadingCoreState(core, changed)).toThrow();
    }
  });
  it("merges pending local progress ahead of the live cursor without modifying either input", () => {
    const state = projectReadingState(body(), sourceId);
    const joined = combineReadingCoreState(core, state, {
      source_id: core.id,
      source_type: core.source_type,
      anchor: { kind: "sentence", index: 1 },
    });
    expect(joined.metadata.resume_anchor).toEqual({
      kind: "sentence",
      index: 1,
    });
    expect(joined.metadata.filename).toBe("book.epub");
    expect(joined.study_highlights).toEqual(["one"]);
    expect(state.metadata.resume_anchor?.index).toBe(0);
    expect(core.metadata.resume_anchor).toBeUndefined();
    expect(() =>
      combineReadingCoreState(core, state, {
        source_id: sourceId,
        source_type: "epub",
        anchor: { kind: "sentence", index: 1 },
      }),
    ).toThrow();
    expect(() =>
      combineReadingCoreState(core, state, {
        source_id: core.id,
        source_type: "epub",
        anchor: { kind: "sentence", index: -1 },
      }),
    ).toThrow();
  });
  it("projects chapter lookup membership separately from other study highlights", () => {
    const state = projectReadingState(
      {
        ...body(),
        study_highlights: ["click-only", "one"],
        lookup_highlight_indices: [1],
      },
      sourceId,
    );
    expect(combineReadingCoreState(core, state).lookupTerms).toEqual(["one"]);
    expect(
      combineReadingCoreState(core, projectReadingState(body(), sourceId))
        .lookupTerms,
    ).toBeUndefined();
  });
  it("rejects malformed or differently bound state instead of normalizing it to zero", () => {
    for (const bad of [
      { ...body(), requested_source_id: "epub:other:0" },
      { ...body(), core_revision: "b".repeat(64) },
      {
        ...body(),
        metadata: { resume_anchor: { kind: "sentence", index: -1 } },
      },
      {
        ...body(),
        metadata: { resume_anchor: { kind: "sentence", index: "0" } },
      },
      { ...body(), study_highlights: null },
      { ...body(), lookup_highlight_indices: [1] },
      { ...body(), lookup_highlight_indices: [0, 0] },
      { ...body(), reader_bootstrap: null },
    ])
      expect(() => projectReadingState(bad, sourceId)).toThrow();
  });
  it("accepts an explicit no-progress response and safely projects optional collocations", () => {
    const state = projectReadingState(
      {
        ...body(),
        metadata: {},
        collocation_bootstrap: {
          anchor_index: 0,
          anchor_source: "start",
          start_index: 0,
          end_index: 2,
          requested_sentence_count: 2,
          cache_hit_count: 1,
          cache_miss_count: 1,
          entries: [
            {
              sentence_index: 0,
              collocations: [
                {
                  text: "one thing",
                  start_word_idx: 0,
                  end_word_idx: 1,
                  difficulty: 2,
                  confidence: 0.9,
                  job: "private",
                },
              ],
            },
          ],
        },
      },
      sourceId,
    );
    expect(state.metadata.resume_anchor).toBeUndefined();
    expect(
      state.collocation_bootstrap?.entries?.[0]?.collocations?.[0],
    ).toEqual({
      text: "one thing",
      start_word_idx: 0,
      end_word_idx: 1,
      difficulty: 2,
      confidence: 0.9,
    });
  });
  it("uses the independent no-store lane and preserves the caller's local anchor hint", async () => {
    const request = vi.fn<Parameters<typeof readReadingState>[0]>(async () =>
      Response.json(body()),
    );
    const state = await readReadingState(
      request,
      {
        sourceId,
        includeCollocationBootstrap: true,
        collocationAnchorIndex: 1,
      },
      new AbortController().signal,
    );
    expect(state.id).toBe(core.id);
    const params = new URL(request.mock.calls[0][0], "https://test")
      .searchParams;
    expect(params.get("source_id")).toBe(sourceId);
    expect(params.get("collocation_anchor_index")).toBe("1");
    expect(request.mock.calls[0][1]).toMatchObject({
      cache: "no-store",
      headers: {},
    });
  });
  it("does not turn an access rejection or transport failure into a usable state", async () => {
    await expect(
      readReadingState(
        vi.fn(async () => new Response(null, { status: 403 })),
        { sourceId },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "forbidden" });
    await expect(
      readReadingState(
        vi.fn(async () => {
          throw new Error("private backend detail");
        }),
        { sourceId },
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code: "unavailable" });
  });
  it("cancels a hung adapter and bounds a body that never resolves", async () => {
    const controller = new AbortController();
    const cancelled = readReadingState(
      vi.fn(() => new Promise<Response>(() => {})),
      { sourceId },
      controller.signal,
    );
    const cancelledAssertion = expect(cancelled).rejects.toMatchObject({
      code: "obsolete",
    });
    controller.abort();
    await cancelledAssertion;
    vi.useFakeTimers();
    const response = Response.json(body());
    vi.spyOn(response, "json").mockImplementation(() => new Promise(() => {}));
    const hung = readReadingState(
      vi.fn(async () => response),
      { sourceId },
      new AbortController().signal,
    );
    const hungAssertion = expect(hung).rejects.toMatchObject({
      code: "unavailable",
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await hungAssertion;
  });
});
