import { afterEach, describe, expect, it, vi } from "vitest";
import { readSentenceStudyHighlights } from "./readSentenceStudyHighlights";

const sourceId = "epub:book@u8:0";
const summary = () => ({
  source_id: sourceId,
  learning_language: "en",
  word_clicks: ["word"],
  phrase_clicks: [],
  unclear_sentences: [
    { sentence_index: 0, unclear_choice: "meaning", max_simplify_stage: 2 },
    { sentence_index: 0, unclear_choice: null, max_simplify_stage: 0 },
  ],
  studied_count: 3,
  clear_count: 1,
  is_complete: true,
});
afterEach(() => vi.useRealTimers());
describe("live Sentence Study summary", () => {
  it("preserves per-record statistics including repeated unclear sentences", async () => {
    const load = vi.fn(async () => summary());
    const result = await readSentenceStudyHighlights(
      load,
      sourceId,
      2,
      new AbortController().signal,
    );
    expect(result).toEqual(summary());
    expect(result.unclear_sentences).toHaveLength(2);
    expect(load).toHaveBeenCalledWith(sourceId, 2, {
      signal: expect.any(AbortSignal),
      learningLanguage: "en",
    });
  });
  it.each([
    null,
    {},
    { ...summary(), source_id: "epub:another:0" },
    { ...summary(), studied_count: -1 },
    { ...summary(), clear_count: 2 },
    { ...summary(), word_clicks: [42] },
    {
      ...summary(),
      unclear_sentences: [{ sentence_index: -1, max_simplify_stage: 0 }],
    },
    { ...summary(), is_complete: "true" },
  ])(
    "rejects missing/mismatched/invalid results instead of inventing zeros (%#)",
    async (raw) => {
      await expect(
        readSentenceStudyHighlights(
          async () => raw,
          sourceId,
          2,
          new AbortController().signal,
        ),
      ).rejects.toMatchObject({ code: "invalid-response" });
    },
  );
  it.each([
    [401, "unauthorized"],
    [403, "forbidden"],
    [404, "not-found"],
    [503, "unavailable"],
  ])("normalizes transport status %s", async (status, code) => {
    await expect(
      readSentenceStudyHighlights(
        async () => {
          throw { status };
        },
        sourceId,
        2,
        new AbortController().signal,
      ),
    ).rejects.toMatchObject({ code });
  });
  it("times out an uncooperative transport and aborts its signal", async () => {
    vi.useFakeTimers();
    let requestSignal!: AbortSignal;
    const promise = readSentenceStudyHighlights(
      (_id, _count, { signal }) => {
        requestSignal = signal;
        return new Promise(() => {});
      },
      sourceId,
      2,
      new AbortController().signal,
    );
    const assertion = expect(promise).rejects.toMatchObject({
      code: "unavailable",
    });
    await vi.advanceTimersByTimeAsync(15_000);
    await assertion;
    expect(requestSignal.aborted).toBe(true);
  });
  it("cancels without waiting for the transport", async () => {
    const controller = new AbortController();
    const promise = readSentenceStudyHighlights(
      () => new Promise(() => {}),
      sourceId,
      2,
      controller.signal,
    );
    const assertion = expect(promise).rejects.toMatchObject({
      code: "obsolete",
    });
    controller.abort();
    await assertion;
  });
});
