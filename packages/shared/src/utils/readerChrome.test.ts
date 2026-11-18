import { describe, expect, it } from "vitest";
import { ReaderChromeTracker } from "./readerChrome";

describe("reader chrome scroll direction", () => {
  it("folds on downward travel and reveals after a deliberate reversal", () => {
    const tracker = new ReaderChromeTracker();
    tracker.scrollTo(100, 600);
    tracker.scrollTo(112, 600);
    expect(tracker.hidden).toBe(false);
    tracker.scrollTo(125, 600);
    expect(tracker.hidden).toBe(true);
    tracker.scrollTo(122, 600);
    expect(tracker.hidden).toBe(true);
    tracker.scrollTo(112, 600);
    expect(tracker.hidden).toBe(false);
  });
  it("ignores restore baselines, viewport reflow and overscroll bounce", () => {
    const tracker = new ReaderChromeTracker();
    tracker.scrollTo(1000, 600);
    expect(tracker.hidden).toBe(false);
    tracker.scrollTo(1040, 600);
    expect(tracker.hidden).toBe(true);
    tracker.scrollTo(980, 664);
    expect(tracker.hidden).toBe(true);
    tracker.scrollTo(960, 664);
    expect(tracker.hidden).toBe(false);
    tracker.scrollTo(-20, 664);
    tracker.scrollTo(0, 664);
    expect(tracker.hidden).toBe(false);
  });
  it("keeps programmatic restore and layout correction out of gesture travel", () => {
    const tracker = new ReaderChromeTracker();
    tracker.scrollTo(0, 600, false);
    tracker.scrollTo(1200, 600, false);
    expect(tracker.hidden).toBe(false);
    tracker.scrollTo(1225, 600, true);
    expect(tracker.hidden).toBe(true);
    tracker.scrollTo(400, 600, false);
    expect(tracker.hidden).toBe(true);
    tracker.scrollTo(385, 600, true);
    expect(tracker.hidden).toBe(false);
  });
  it("supports paged readers without vertical scroll offsets", () => {
    const tracker = new ReaderChromeTracker();
    tracker.scrollBy(120);
    expect(tracker.hidden).toBe(true);
    tracker.scrollBy(-20);
    expect(tracker.hidden).toBe(false);
    tracker.scrollBy(Number.NaN);
    expect(tracker.hidden).toBe(false);
  });
});
