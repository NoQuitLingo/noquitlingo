import * as React from "react";
// @ts-expect-error react-test-renderer types are not installed in this workspace.
import { act, create } from "react-test-renderer";
import { describe, expect, it } from "vitest";

import {
  createStreamingRevealPlan,
  getStreamingVisibleText,
  splitStreamingRevealPieces,
  useStreamingTextReveal,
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

  it("keeps prior reveal ranges while adding the newly rendered suffix", () => {
    type Props = { text: string; isStreaming: boolean; resetKey: string };
    let props: Props = {
      text: "First ",
      isStreaming: true,
      resetKey: "answer-1",
    };
    let value!: ReturnType<typeof useStreamingTextReveal>;

    function Harness() {
      value = useStreamingTextReveal(props);
      return null;
    }

    let renderer: ReturnType<typeof create>;
    act(() => {
      renderer = create(<Harness />);
    });
    expect(value.revealPlan[0]?.start).toBe(0);

    props = { ...props, text: "First second " };
    act(() => renderer.update(<Harness />));
    expect(value.revealPlan).toEqual([
      { start: 0, end: 6, step: 0 },
      { start: 6, end: 13, step: 0 },
    ]);

    props = { text: "Reset ", isStreaming: true, resetKey: "answer-2" };
    act(() => renderer.update(<Harness />));
    expect(value.revealPlan[0]?.start).toBe(0);
  });
});
