import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useSentenceStudyCompletion } from "./useSentenceStudyCompletion";
import type { StudyHighlightsLoader } from "../utils/readSentenceStudyHighlights";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
const sourceId = "epub:book@u8:0";
const summary = {
  learning_language: "en",
  source_id: sourceId,
  word_clicks: [],
  phrase_clicks: [],
  unclear_sentences: [],
  studied_count: 3,
  clear_count: 3,
  is_complete: true,
};
let tree: ReactTestRenderer;
let result: ReturnType<typeof useSentenceStudyCompletion>;
async function mount(load: StudyHighlightsLoader) {
  function Harness() {
    result = useSentenceStudyCompletion(load);
    return null;
  }
  await act(async () => {
    tree = create(<Harness />);
  });
}
function deferred() {
  let resolve!: (value: unknown) => void;
  const promise = new Promise<unknown>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
afterEach(async () => {
  await act(async () => {
    tree?.unmount();
  });
});
describe("Sentence Study completion read owner", () => {
  it("retries only the failed read without reinitializing the completed session", async () => {
    const load = vi
      .fn()
      .mockRejectedValueOnce({ status: 503 })
      .mockResolvedValue(summary);
    await mount(load);
    await act(async () => {
      await result.start({
        sourceId,
        totalSentences: 3,
        learningLanguage: "en",
        isCurrent: () => true,
      });
    });
    expect(result.state).toEqual({ status: "error", data: null });
    await act(async () => {
      await result.retry();
    });
    expect(result.state).toEqual({ status: "ready", data: summary });
    expect(load).toHaveBeenCalledTimes(2);
  });
  it.each([401, 403, 404])(
    "retires the active content after summary denial %s",
    async (status) => {
      const denied = vi.fn();
      await mount(async () => {
        throw { status };
      });
      await act(async () => {
        await result.start({
          sourceId,
          totalSentences: 3,
          learningLanguage: "en",
          isCurrent: () => true,
          onDenied: denied,
        });
      });
      expect(result.state.status).toBe("error");
      expect(denied).toHaveBeenCalledExactlyOnceWith(status);
    },
  );
  it("ignores the first owner's late results after a replacement read", async () => {
    const held = deferred();
    const load = vi
      .fn()
      .mockReturnValueOnce(held.promise)
      .mockResolvedValue(summary);
    await mount(load);
    let first!: Promise<void>;
    await act(async () => {
      first = result.start({
        sourceId,
        totalSentences: 3,
        learningLanguage: "en",
        isCurrent: () => true,
      });
    });
    expect(result.state).toEqual({ status: "loading", data: null });
    await act(async () => {
      await result.start({
        sourceId,
        totalSentences: 3,
        learningLanguage: "en",
        isCurrent: () => true,
      });
    });
    await act(async () => {
      held.resolve({ ...summary, clear_count: 0 });
      await first;
    });
    expect(result.state).toEqual({ status: "ready", data: summary });
    expect(load.mock.calls[0][2].signal.aborted).toBe(true);
  });
  it.each(["reset", "unmount", "retired-runtime"] as const)(
    "cannot publish/retry a retired request (%s)",
    async (action) => {
      const held = deferred();
      const load = vi.fn(() => held.promise);
      const denied = vi.fn();
      let current = true;
      await mount(load);
      let pending!: Promise<void>;
      await act(async () => {
        pending = result.start({
          sourceId,
          totalSentences: 3,
          learningLanguage: "en",
          isCurrent: () => current,
          onDenied: denied,
        });
      });
      await act(async () => {
        if (action === "reset") result.reset();
        else if (action === "unmount") tree.unmount();
        else current = false;
      });
      await act(async () => {
        held.resolve(summary);
        await pending;
        await result.retry();
      });
      expect(result.state.data).toBeNull();
      expect(load).toHaveBeenCalledTimes(1);
      expect(denied).not.toHaveBeenCalled();
    },
  );
});
