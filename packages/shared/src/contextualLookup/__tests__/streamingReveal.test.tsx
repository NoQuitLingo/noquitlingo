import * as React from "react";
import { act, create } from "react-test-renderer";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  STREAMING_REVEAL_INTERVAL_MS,
  createStreamingRevealPlan,
  getStreamingVisibleText,
  splitStreamingRevealPieces,
  usePacedStreamingTextReveal,
} from "../streamingReveal";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;

describe("streamingReveal", () => {
  it("holds an incomplete Latin word until a delimiter or stream completion", () => {
    expect(getStreamingVisibleText("It means under", true)).toBe("It means ");
    expect(getStreamingVisibleText("It means under ", true)).toBe(
      "It means under ",
    );
    expect(getStreamingVisibleText("It means under", false)).toBe(
      "It means under",
    );
  });

  it("does not expose a dangling Markdown opener before its word", () => {
    expect(getStreamingVisibleText("It is **clear", true)).toBe("It is ");
  });

  it("allows CJK characters to reveal as soon as they arrive", () => {
    expect(getStreamingVisibleText("表示清", true)).toBe("表示清");
  });

  it("creates one step per short word sequence and caps cached responses", () => {
    expect(createStreamingRevealPlan("one two three ", 0)).toEqual([
      { start: 0, end: 4, step: 0 },
      { start: 4, end: 8, step: 1 },
      { start: 8, end: 14, step: 2 },
    ]);

    const longPlan = createStreamingRevealPlan(
      Array.from({ length: 30 }, (_, index) => `word${index}`).join(" "),
      0,
    );
    expect(longPlan).toHaveLength(12);
    expect(longPlan.at(-1)?.step).toBe(11);
  });

  it("splits rendered text using its raw Markdown offsets", () => {
    const markdown = "Old **fresh words**";
    const plan = createStreamingRevealPlan(markdown, 4);

    expect(splitStreamingRevealPieces("Old ", 0, plan)).toEqual([
      { text: "Old ", revealStep: null },
    ]);
    expect(splitStreamingRevealPieces("fresh words", 6, plan)).toEqual([
      { text: "fresh ", revealStep: 0 },
      { text: "words", revealStep: 1 },
    ]);
  });

  describe("paced presentation", () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it("releases complete-word groups at a fixed cadence", () => {
      type Props = { text: string; isStreaming: boolean };
      let props: Props = {
        text: "One two three four five six seven ",
        isStreaming: true,
      };
      let value!: ReturnType<typeof usePacedStreamingTextReveal>;

      function Harness() {
        value = usePacedStreamingTextReveal(props);
        return null;
      }

      let renderer: ReturnType<typeof create>;
      act(() => {
        renderer = create(<Harness />);
      });

      expect(value.visibleText).toBe("One two three four five six ");
      expect(value.revealPlan).toEqual([{ start: 0, end: 28, step: 0 }]);

      act(() => {
        vi.advanceTimersByTime(STREAMING_REVEAL_INTERVAL_MS);
      });

      expect(value.visibleText).toBe(props.text);
      expect(value.revealPlan).toEqual([
        { start: 0, end: 28, step: 1 },
        { start: 28, end: 34, step: 0 },
      ]);

      act(() => renderer.unmount());
    });

    it("drains a buffered 24-word SSE burst within three visual ticks", () => {
      const text = `${Array.from({ length: 24 }, (_, index) => `word${index + 1}`).join(" ")} `;
      let value!: ReturnType<typeof usePacedStreamingTextReveal>;

      function Harness() {
        value = usePacedStreamingTextReveal({ text, isStreaming: true });
        return null;
      }

      let renderer: ReturnType<typeof create>;
      act(() => {
        renderer = create(<Harness />);
      });

      for (let tick = 0; tick < 3; tick += 1) {
        act(() => {
          vi.advanceTimersByTime(STREAMING_REVEAL_INTERVAL_MS);
        });
      }

      expect(value.visibleText).toBe(text);

      act(() => renderer.unmount());
    });

    it("keeps draining buffered text after transport completion", () => {
      type Props = { text: string; isStreaming: boolean };
      let props: Props = {
        text: "One two three four five six seven eight nine ten eleven twelve ",
        isStreaming: true,
      };
      let value!: ReturnType<typeof usePacedStreamingTextReveal>;

      function Harness() {
        value = usePacedStreamingTextReveal(props);
        return null;
      }

      let renderer: ReturnType<typeof create>;
      act(() => {
        renderer = create(<Harness />);
      });

      props = { ...props, isStreaming: false };
      act(() => renderer.update(<Harness />));
      expect(value.visibleText).toBe("One two three four five six ");

      act(() => {
        vi.advanceTimersByTime(STREAMING_REVEAL_INTERVAL_MS);
      });
      expect(value.visibleText).toBe(props.text);

      act(() => renderer.unmount());
    });

    it("renders an initially completed response without pacing", () => {
      let value!: ReturnType<typeof usePacedStreamingTextReveal>;

      function Harness() {
        value = usePacedStreamingTextReveal({
          text: "Cached response",
          isStreaming: false,
        });
        return null;
      }

      let renderer: ReturnType<typeof create>;
      act(() => {
        renderer = create(<Harness />);
      });

      expect(value).toEqual({
        visibleText: "Cached response",
        revealPlan: [],
      });

      act(() => renderer.unmount());
    });
  });
});
