import { act, render, screen } from "@testing-library/react";
import { BookOpen } from "lucide-react";
import { describe, expect, it, vi } from "vitest";

import { StackedContinueCard } from "./stackedContinueCard";
import type { ContinueItem } from "./types";

const continueItem = (chapter: number): ContinueItem => ({
  id: `chapter-${chapter}`,
  title: "A Test Book",
  type: "Reading",
  subtitle: `Chapter ${chapter}`,
  chapterBadge: `Ch ${chapter}`,
  progress: chapter * 10,
  coverGlyph: "AT",
  coverTone:
    "from-action-primary-bg/20 via-action-secondary-bg/20 to-status-info-fg/20",
  actionText: "Continue",
  path: `/reading/${chapter}`,
  icon: BookOpen,
});

describe("StackedContinueCard", () => {
  it("fans two unfinished chapters symmetrically with a badge on each card", () => {
    const chapters = [continueItem(4), continueItem(3)];

    const { container } = render(
      <StackedContinueCard
        item={{
          ...chapters[0],
          stackedItems: chapters,
          stackCount: chapters.length,
        }}
      />,
    );

    expect(screen.getByTestId("stacked-continue-card")).toHaveClass(
      "w-[132px]",
      "self-center",
      "sm:w-[170px]",
    );
    const front = container.querySelector<HTMLElement>(
      '[data-continue-stack-layer="front"]',
    );
    const back = container.querySelector<HTMLElement>(
      '[data-continue-stack-layer="back"]',
    );
    expect(front).toHaveClass("inset-0", "-rotate-[5deg]");
    expect(back).toHaveClass("inset-0", "rotate-[5deg]");
    expect(front?.className).not.toContain("group-hover:-rotate");
    expect(back?.className).not.toContain("group-hover:rotate");
    expect(screen.queryByTestId("stacked-chapter-badges")).toBeNull();
    expect(front?.contains(screen.getByText("Ch 4"))).toBe(true);
    expect(back?.contains(screen.getByText("Ch 3"))).toBe(true);
    expect(screen.getByText("+1")).toBeVisible();
  });

  it("keeps every chapter badge on its card in a three-card fan", () => {
    const chapters = [continueItem(4), continueItem(3), continueItem(2)];

    const { container } = render(
      <StackedContinueCard
        item={{
          ...chapters[0],
          stackedItems: chapters,
          stackCount: chapters.length,
        }}
      />,
    );

    const layers = Array.from(
      container.querySelectorAll<HTMLElement>("[data-continue-stack-layer]"),
    );
    expect(layers).toHaveLength(3);
    layers.forEach((layer) => expect(layer).toHaveClass("inset-0"));
    expect(layers.map((layer) => layer.dataset.continueStackLayer)).toEqual([
      "back",
      "middle",
      "front",
    ]);
    expect(layers[2].contains(screen.getByText("Ch 4"))).toBe(true);
    expect(layers[1].contains(screen.getByText("Ch 3"))).toBe(true);
    expect(layers[0].contains(screen.getByText("Ch 2"))).toBe(true);
    expect(screen.getByText("+2")).toBeVisible();
    expect(screen.getByText("A Test Book, 3 unfinished chapters")).toHaveClass(
      "sr-only",
    );
  });

  it("hands a completed chapter off to the actionable next chapter", () => {
    vi.useFakeTimers();
    const completed = {
      ...continueItem(1),
      progress: 100,
    };
    const next = {
      ...continueItem(2),
      progress: 0,
    };
    const rendered = render(
      <StackedContinueCard
        item={{
          ...next,
          stackedItems: [completed, next],
          stackCount: 2,
          stackTransition: "completed_to_next",
        }}
      />,
    );

    try {
      const stack = screen.getByTestId("stacked-continue-card");
      const completedLayer = rendered.container.querySelector<HTMLElement>(
        '[data-continue-handoff-role="completed"]',
      );
      const nextLayer = rendered.container.querySelector<HTMLElement>(
        '[data-continue-handoff-role="next"]',
      );
      expect(stack).toHaveAttribute("data-handoff-state", "completed");
      expect(completedLayer).toHaveClass("opacity-100");
      expect(nextLayer).toHaveClass("rotate-[5deg]");
      expect(screen.getByText("Next")).toBeVisible();

      act(() => vi.advanceTimersByTime(650));

      expect(stack).toHaveAttribute("data-handoff-state", "next");
      expect(completedLayer).toHaveClass("opacity-0");
      expect(nextLayer).toHaveClass("rotate-0");
    } finally {
      rendered.unmount();
      vi.useRealTimers();
    }
  });

  it("renders a normal cover for a single continue item", () => {
    const { container } = render(
      <StackedContinueCard item={continueItem(1)} />,
    );

    expect(screen.queryByTestId("stacked-continue-card")).toBeNull();
    expect(container.querySelector("[data-continue-stack-layer]")).toBeNull();
    expect(screen.getByText("Ch 1")).toBeVisible();
  });
});
