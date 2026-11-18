/** @vitest-environment jsdom */
import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import {
  buildQuickJumpLabels,
  calculateQuickJumpTextSpacing,
  layoutQuickJumpBadges,
  sortQuickJumpTargetsByVisualPosition,
  useQuickJump,
  type QuickJumpLayoutTarget,
  type QuickJumpRect,
} from "./useQuickJump";

const rect = (
  left: number,
  top: number,
  width = 28,
  height = 18,
): QuickJumpRect => ({
  left,
  top,
  right: left + width,
  bottom: top + height,
  width,
  height,
});

const createQuickJumpShell = () => {
  const shell = document.createElement("div");
  const segment = document.createElement("div");
  segment.dataset.audioSegmentActive = "true";
  segment.dataset.audioSegmentIndex = "0";
  const textContainer = document.createElement("div");
  textContainer.dataset.audioSegmentText = "true";
  const word = document.createElement("span");
  word.dataset.word = "paranoid";
  word.dataset.sentence = "A paranoid is someone who is paranoid.";
  word.textContent = "paranoid";
  const wordRect = rect(80, 120, 72, 20);
  vi.spyOn(word, "getClientRects").mockReturnValue([
    wordRect as DOMRect,
  ] as unknown as DOMRectList);
  vi.spyOn(word, "getBoundingClientRect").mockReturnValue(wordRect as DOMRect);
  word.scrollIntoView = vi.fn();
  textContainer.append(word);
  segment.append(textContainer);
  shell.append(segment);
  return { shell, textContainer };
};

const renderQuickJump = (isPlaying = true) => {
  const { shell, textContainer } = createQuickJumpShell();
  const onPause = vi.fn();
  const onPlay = vi.fn();
  const onLookupWord = vi.fn();
  const onLookupPlaybackIntent = vi.fn();
  const hook = renderHook(() =>
    useQuickJump({
      playerShellRef: { current: shell },
      activeSegmentIndex: 0,
      isPlaying,
      selectedWord: null,
      onPause,
      onPlay,
      cancelFocusReplayFlow: vi.fn(),
      markPodcastInteraction: vi.fn(),
      addToast: vi.fn(),
      onLookupWord,
      onLookupPlaybackIntent,
    }),
  );
  return {
    ...hook,
    textContainer,
    onPause,
    onPlay,
    onLookupWord,
    onLookupPlaybackIntent,
  };
};

describe("useQuickJump", () => {
  it("does not target mounted words while the transcript is in Mask", () => {
    const quickJump = renderQuickJump();
    const segment = quickJump.textContainer.parentElement!;
    segment.dataset.audioSegmentMasked = "true";

    act(() => quickJump.result.current.enterQuickJump());

    expect(quickJump.result.current.quickJumpActive).toBe(false);
    expect(quickJump.result.current.quickJumpTargets).toEqual([]);
    expect(quickJump.onPause).not.toHaveBeenCalled();
    expect(quickJump.textContainer.dataset.quickJumpSpacing).toBeUndefined();

    delete segment.dataset.audioSegmentMasked;
    act(() => quickJump.result.current.enterQuickJump());
    expect(quickJump.result.current.quickJumpActive).toBe(true);
    quickJump.unmount();
  });

  it("adds and restores vertical-only subtitle spacing", () => {
    const quickJump = renderQuickJump();
    quickJump.textContainer.style.lineHeight = "28px";
    quickJump.textContainer.style.paddingTop = "3px";
    quickJump.textContainer.style.paddingLeft = "7px";
    quickJump.textContainer.style.wordSpacing = "5px";

    act(() => quickJump.result.current.enterQuickJump());

    expect(quickJump.result.current.quickJumpActive).toBe(true);
    expect(quickJump.onPause).toHaveBeenCalledOnce();
    expect(
      parseFloat(quickJump.textContainer.style.lineHeight),
    ).toBeGreaterThan(28);
    expect(
      parseFloat(quickJump.textContainer.style.paddingTop),
    ).toBeGreaterThan(3);
    expect(quickJump.textContainer.style.paddingLeft).toBe("7px");
    expect(quickJump.textContainer.style.wordSpacing).toBe("5px");
    expect(quickJump.textContainer.dataset.quickJumpSpacing).toBe("true");

    act(() => quickJump.result.current.exitQuickJump(false));

    expect(quickJump.textContainer.style.lineHeight).toBe("28px");
    expect(quickJump.textContainer.style.paddingTop).toBe("3px");
    expect(quickJump.textContainer.style.paddingLeft).toBe("7px");
    expect(quickJump.textContainer.style.wordSpacing).toBe("5px");
    expect(quickJump.textContainer.dataset.quickJumpSpacing).toBeUndefined();
    quickJump.unmount();
  });

  it.each([
    { isPlaying: true, expectedIntent: true },
    { isPlaying: false, expectedIntent: false },
  ])(
    "transfers $expectedIntent when lookup starts with isPlaying=$isPlaying",
    ({ isPlaying, expectedIntent }) => {
      const quickJump = renderQuickJump(isPlaying);

      act(() => quickJump.result.current.enterQuickJump());
      act(() => quickJump.result.current.runQuickJumpLookup(0));

      expect(quickJump.onLookupPlaybackIntent).toHaveBeenCalledWith(
        expectedIntent,
      );
      expect(quickJump.onLookupWord).toHaveBeenCalledWith(
        "paranoid",
        "A paranoid is someone who is paranoid.",
        undefined,
      );
      expect(quickJump.onPlay).not.toHaveBeenCalled();
      quickJump.unmount();
    },
  );

  it.each([
    { isPlaying: true, expectedPlayCalls: 1 },
    { isPlaying: false, expectedPlayCalls: 0 },
  ])(
    "restores only playback that Quick Jump paused (isPlaying=$isPlaying)",
    ({ isPlaying, expectedPlayCalls }) => {
      const quickJump = renderQuickJump(isPlaying);

      act(() => quickJump.result.current.enterQuickJump());
      act(() => quickJump.result.current.exitQuickJump());

      expect(quickJump.onPlay).toHaveBeenCalledTimes(expectedPlayCalls);
      expect(quickJump.onLookupPlaybackIntent).not.toHaveBeenCalled();
      quickJump.unmount();
    },
  );
});

describe("buildQuickJumpLabels", () => {
  it("uses home-row labels first, then two-key labels", () => {
    const labels = buildQuickJumpLabels(28);

    expect(labels.slice(0, 4)).toEqual(["a", "s", "d", "f"]);
    expect(labels[24]).toBe("m");
    expect(labels.slice(25)).toEqual(["aa", "as", "ad"]);
  });
});

describe("sortQuickJumpTargetsByVisualPosition", () => {
  it("orders targets by visual rows, then left-to-right within a row", () => {
    const ordered = sortQuickJumpTargetsByVisualPosition([
      { id: "second-row", rect: rect(20, 54) },
      { id: "first-row-right", rect: rect(120, 12) },
      { id: "first-row-left", rect: rect(40, 10) },
      { id: "third-row", rect: rect(10, 92) },
    ]);

    expect(ordered.map((target) => target.id)).toEqual([
      "first-row-left",
      "first-row-right",
      "second-row",
      "third-row",
    ]);
  });
});

describe("layoutQuickJumpBadges", () => {
  const target = (
    id: string,
    label: string,
    targetRect: QuickJumpRect,
  ): QuickJumpLayoutTarget => ({
    id,
    label,
    rect: targetRect,
    isSelected: false,
    isCollocation: false,
  });
  const badgesOverlap = (
    left: ReturnType<typeof layoutQuickJumpBadges>[number],
    right: ReturnType<typeof layoutQuickJumpBadges>[number],
  ) =>
    !(
      left.centerX + left.width / 2 <= right.centerX - right.width / 2 ||
      right.centerX + right.width / 2 <= left.centerX - left.width / 2 ||
      left.y + 14 <= right.y ||
      right.y + 14 <= left.y
    );

  it("centers every badge directly above its unchanged target", () => {
    const targets = [
      target("upper-a", "a", rect(32, 100, 24, 18)),
      target("upper-s", "s", rect(58, 100, 24, 18)),
      target("lower-d", "d", rect(32, 150, 24, 18)),
      target("lower-f", "f", rect(58, 150, 24, 18)),
    ];
    const badges = layoutQuickJumpBadges(targets);

    for (const item of targets) {
      const badge = badges.find((candidate) => candidate.id === item.id);
      expect(badge).toBeDefined();
      expect(badge?.centerX ?? 0).toBeCloseTo(
        item.rect.left + item.rect.width / 2,
        5,
      );
      expect((badge?.y ?? Infinity) + 14).toBeLessThanOrEqual(item.rect.top);
    }
  });

  it("uses vertical lanes instead of moving or overlapping dense labels", () => {
    const targets = [
      target("word-a", "a", rect(80, 120, 8, 20)),
      target("word-s", "s", rect(90, 120, 8, 20)),
      target("word-d", "d", rect(100, 120, 8, 20)),
      target("word-f", "f", rect(110, 120, 8, 20)),
      target("word-g", "g", rect(120, 120, 8, 20)),
      target("word-h", "h", rect(130, 120, 8, 20)),
    ];
    const badges = layoutQuickJumpBadges(targets);

    expect(new Set(badges.map((badge) => badge.y)).size).toBeGreaterThan(1);
    for (let index = 0; index < badges.length; index++) {
      expect(badges[index].centerX).toBe(
        targets[index].rect.left + targets[index].rect.width / 2,
      );
      for (let other = index + 1; other < badges.length; other++) {
        expect(
          badgesOverlap(badges[index], badges[other]),
          `${badges[index].id} overlaps ${badges[other].id}`,
        ).toBe(false);
      }
    }
  });

  it("calculates enough vertical-only spacing for wrapped rows and badge lanes", () => {
    const targets = [
      target("word-a", "a", rect(40, 100, 8, 20)),
      target("word-s", "s", rect(50, 100, 8, 20)),
      target("word-d", "d", rect(60, 100, 8, 20)),
      target("lower-f", "f", rect(40, 128, 8, 20)),
    ];
    const spacing = calculateQuickJumpTextSpacing(targets, 28, 3);

    expect(spacing.laneCount).toBeGreaterThan(1);
    expect(spacing.lineHeight).toBeGreaterThan(28);
    expect(spacing.paddingTop).toBeGreaterThan(3);

    const expandedTargets = targets.map((item) =>
      item.id === "lower-f"
        ? { ...item, rect: rect(40, 100 + spacing.lineHeight, 8, 20) }
        : item,
    );
    const badges = layoutQuickJumpBadges(expandedTargets);
    const wordRects = expandedTargets.map((item) => item.rect);

    for (const badge of badges) {
      const badgeRect = {
        left: badge.centerX - badge.width / 2,
        right: badge.centerX + badge.width / 2,
        top: badge.y,
        bottom: badge.y + 14,
      };
      for (const wordRect of wordRects) {
        const overlaps = !(
          badgeRect.right <= wordRect.left ||
          wordRect.right <= badgeRect.left ||
          badgeRect.bottom <= wordRect.top ||
          wordRect.bottom <= badgeRect.top
        );
        expect(overlaps, `${badge.id} covers subtitle text`).toBe(false);
      }
    }
  });

  it("centers phrase and viewport-edge badges without horizontal fallback", () => {
    const targets = [
      target("phrase", "aw", rect(120, 160, 220, 18)),
      target("edge", "a", rect(0, 220, 8, 18)),
    ];
    const badges = layoutQuickJumpBadges(targets);

    expect(badges[0].centerX).toBe(230);
    expect(badges[1].centerX).toBe(4);
  });
});
