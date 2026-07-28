import React from "react";
import { render, screen } from "@testing-library/react-native";

import { StackedContinueCardMobile } from "./stackedContinueCard";
import type { ContinueItem } from "./navTypes";

const Icon = () => null;

const continueItem = (chapter: number): ContinueItem => ({
  id: `chapter-${chapter}`,
  title: "A Test Book",
  type: "Reading",
  subtitle: `Chapter ${chapter}`,
  chapterBadge: `Ch ${chapter}`,
  progress: chapter * 10,
  coverGlyph: "AT",
  coverImage: `https://example.com/chapter-${chapter}.jpg`,
  path: `/reading/${chapter}`,
  icon: Icon,
});

describe("StackedContinueCardMobile", () => {
  it("fans same-book chapters into one card with visible labels", () => {
    const resolveCoverUri = jest.fn((uri?: string) => uri);
    const chapters = [continueItem(4), continueItem(3), continueItem(2)];

    render(
      <StackedContinueCardMobile
        item={{
          ...chapters[0],
          stackedItems: chapters,
          stackCount: chapters.length,
        }}
        recyclingKey="book-stack"
        resolveCoverUri={resolveCoverUri}
        toneIndex={2}
      />,
    );

    expect(screen.getByTestId("stacked-continue-card")).toBeTruthy();
    expect(screen.getByLabelText(/3 unfinished chapters/i)).toBeTruthy();
    expect(screen.getAllByText("Ch 4").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Ch 3").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Ch 2").length).toBeGreaterThan(0);
    expect(screen.getByText("+2")).toBeTruthy();
    expect(resolveCoverUri).toHaveBeenCalledTimes(3);
  });

  it("uses the normal cover path for a single item", () => {
    render(
      <StackedContinueCardMobile
        item={continueItem(1)}
        recyclingKey="book-single"
        resolveCoverUri={(uri) => uri}
        toneIndex={1}
      />,
    );

    expect(screen.queryByTestId("stacked-continue-card")).toBeNull();
    expect(screen.getByText("Ch 1")).toBeTruthy();
    expect(screen.queryByText("+0")).toBeNull();
  });
});
