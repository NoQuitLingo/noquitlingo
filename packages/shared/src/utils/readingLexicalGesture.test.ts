import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createReadingLexicalGesture,
  READING_DOUBLE_ACTIVATION_MS,
} from "./readingLexicalGesture";

describe("Reading lexical gestures", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  const activation = (highlighted = true, key = "sentence:0:word:2") => ({
    key,
    highlighted,
    single: vi.fn(),
    markKnown: vi.fn(),
  });

  it("defers highlighted singles, then performs the original action once", () => {
    const gestures = createReadingLexicalGesture();
    const input = activation();
    gestures.activate(input);
    expect(input.single).not.toHaveBeenCalled();
    vi.advanceTimersByTime(READING_DOUBLE_ACTIVATION_MS);
    expect(input.single).toHaveBeenCalledOnce();
    expect(input.markKnown).not.toHaveBeenCalled();
  });

  it("performs only mastery for a highlighted double activation", () => {
    const gestures = createReadingLexicalGesture();
    const input = activation();
    gestures.activate(input);
    vi.advanceTimersByTime(100);
    gestures.activate(input);
    vi.runAllTimers();
    expect(input.single).not.toHaveBeenCalled();
    expect(input.markKnown).toHaveBeenCalledOnce();
  });

  it("freezes unhighlighted eligibility across an optimistic repaint", () => {
    const gestures = createReadingLexicalGesture();
    const first = activation(false);
    const repainted = activation(true);
    gestures.activate(first);
    expect(first.single).toHaveBeenCalledOnce();
    gestures.activate(repainted);
    vi.runAllTimers();
    expect(repainted.single).not.toHaveBeenCalled();
    expect(repainted.markKnown).not.toHaveBeenCalled();
    expect(first.markKnown).not.toHaveBeenCalled();
  });

  it("does not merge different occurrences or drop their singles", () => {
    const gestures = createReadingLexicalGesture();
    const first = activation();
    const second = activation(true, "sentence:0:word:5");
    gestures.activate(first);
    gestures.activate(second);
    vi.runAllTimers();
    expect(first.single).toHaveBeenCalledOnce();
    expect(second.single).toHaveBeenCalledOnce();
    expect(first.markKnown).not.toHaveBeenCalled();
  });

  it("does not swallow a new click sequence after closing a lookup popup", () => {
    const gestures = createReadingLexicalGesture();
    const first = activation(false);
    gestures.activate(first);
    gestures.activate({ ...first, isContinuation: false });
    expect(first.single).toHaveBeenCalledTimes(2);
    expect(first.markKnown).not.toHaveBeenCalled();
  });

  it("cancels pending work when the reader retires or scrolling wins", () => {
    const gestures = createReadingLexicalGesture();
    const input = activation();
    gestures.activate(input);
    gestures.cancel();
    vi.runAllTimers();
    expect(input.single).not.toHaveBeenCalled();
    expect(input.markKnown).not.toHaveBeenCalled();
  });
});
