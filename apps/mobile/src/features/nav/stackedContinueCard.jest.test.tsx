import React from "react";
import { Animated, StyleSheet } from "react-native";
import { act, render, screen } from "@testing-library/react-native";

import {
  ContinueCardCopyMobile,
  getContinueCardSlotWidth,
  StackedContinueCardMobile,
} from "./stackedContinueCard";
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
  it("fans two full-size cards symmetrically without duplicate chapter pills", () => {
    const chapters = [continueItem(4), continueItem(3)];

    render(
      <StackedContinueCardMobile
        item={{
          ...chapters[0],
          stackedItems: chapters,
          stackCount: chapters.length,
        }}
        isActive
        recyclingKey="two-card-stack"
        resolveCoverUri={(uri) => uri}
        toneIndex={2}
      />,
    );

    const frontLayer = screen.getByTestId("continue-stack-layer-front");
    const backLayer = screen.getByTestId("continue-stack-layer-back");
    expect(StyleSheet.flatten(frontLayer.props.style)).toMatchObject({
      bottom: 0,
      left: 0,
      right: 0,
      top: 0,
      transform: [{ translateX: -4 }, { rotate: "-5deg" }],
      transformOrigin: "bottom",
    });
    expect(StyleSheet.flatten(backLayer.props.style)).toMatchObject({
      bottom: 0,
      left: 0,
      right: 0,
      top: 0,
      transform: [{ translateX: 4 }, { rotate: "5deg" }],
      transformOrigin: "bottom",
    });
    expect(screen.getAllByText("Ch 4")).toHaveLength(1);
    expect(screen.getAllByText("Ch 3")).toHaveLength(1);
    expect(
      StyleSheet.flatten(
        screen.getByTestId("continue-stack-count").props.style,
      ),
    ).toMatchObject({
      left: 6,
    });
    expect(screen.getByText("+1")).toBeTruthy();
  });

  it("hands a completed chapter off to the actionable next chapter", () => {
    const completed = { ...continueItem(1), progress: 100 };
    const next = { ...continueItem(2), progress: 0 };

    render(
      <StackedContinueCardMobile
        item={{
          ...next,
          stackedItems: [completed, next],
          stackCount: 2,
          stackTransition: "completed_to_next",
        }}
        isActive
        recyclingKey="next-chapter-handoff"
        resolveCoverUri={(uri) => uri}
        toneIndex={2}
      />,
    );

    expect(screen.getByTestId("continue-handoff-completed")).toBeTruthy();
    expect(screen.getByTestId("continue-handoff-next")).toBeTruthy();
    expect(screen.getByLabelText("Ch 1 completed. Ch 2 ready.")).toBeTruthy();
    expect(screen.getByText("Next")).toBeTruthy();
    expect(screen.getAllByText("Ch 1")).toHaveLength(1);
    expect(screen.getAllByText("Ch 2")).toHaveLength(1);
  });

  it("settles an interrupted handoff and does not replay it when Home becomes active again", () => {
    jest.useFakeTimers();
    const completed = { ...continueItem(1), progress: 100 };
    const next = { ...continueItem(2), progress: 0 };
    const timingSpy = jest.spyOn(Animated, "timing");
    const setValueSpy = jest.spyOn(Animated.Value.prototype, "setValue");
    const renderCard = (isActive: boolean) => (
      <StackedContinueCardMobile
        isActive={isActive}
        item={{
          ...next,
          stackedItems: [completed, next],
          stackCount: 2,
          stackTransition: "completed_to_next",
        }}
        recyclingKey="focused-next-chapter-handoff"
        resolveCoverUri={(uri) => uri}
        toneIndex={2}
      />
    );
    const rendered = render(renderCard(true));

    try {
      act(() => {
        jest.advanceTimersByTime(650);
      });
      expect(timingSpy).toHaveBeenCalledTimes(1);
      setValueSpy.mockClear();

      rendered.rerender(renderCard(false));
      rendered.rerender(renderCard(true));
      act(() => {
        jest.advanceTimersByTime(650);
      });

      expect(timingSpy).toHaveBeenCalledTimes(1);
      expect(setValueSpy).toHaveBeenCalledWith(1);
      expect(setValueSpy).not.toHaveBeenCalledWith(0);
    } finally {
      rendered.unmount();
      timingSpy.mockRestore();
      setValueSpy.mockRestore();
      jest.useRealTimers();
    }
  });

  it("waits for first visibility and animates again only for a new chapter handoff", () => {
    jest.useFakeTimers();
    const timingSpy = jest.spyOn(Animated, "timing");
    const card = (isActive: boolean, chapter: number) => {
      const next = continueItem(chapter);
      return (
        <StackedContinueCardMobile
          isActive={isActive}
          item={{
            ...next,
            stackedItems: [continueItem(chapter - 1), next],
            stackCount: 2,
            stackTransition: "completed_to_next",
          }}
          recyclingKey="handoff"
          resolveCoverUri={(uri) => uri}
          toneIndex={2}
        />
      );
    };
    const rendered = render(card(false, 2));
    try {
      act(() => jest.advanceTimersByTime(2000));
      expect(timingSpy).not.toHaveBeenCalled();
      rendered.rerender(card(true, 2));
      act(() => jest.advanceTimersByTime(200));
      rendered.rerender(card(false, 2));
      act(() => jest.advanceTimersByTime(2000));
      expect(timingSpy).not.toHaveBeenCalled();
      rendered.rerender(card(true, 2));
      act(() => jest.advanceTimersByTime(2000));
      expect(timingSpy).toHaveBeenCalledTimes(1);
      // Fresh result objects for the same handoff are not another completion.
      rendered.rerender(card(true, 2));
      act(() => jest.advanceTimersByTime(2000));
      expect(timingSpy).toHaveBeenCalledTimes(1);
      rendered.rerender(card(true, 3));
      act(() => jest.advanceTimersByTime(2000));
      expect(timingSpy).toHaveBeenCalledTimes(2);
    } finally {
      rendered.unmount();
      timingSpy.mockRestore();
      jest.useRealTimers();
    }
  });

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
        isActive
        recyclingKey="book-stack"
        resolveCoverUri={resolveCoverUri}
        toneIndex={2}
      />,
    );

    expect(screen.getByTestId("stacked-continue-card")).toBeTruthy();
    expect(screen.getByLabelText(/3 unfinished chapters/i)).toBeTruthy();
    expect(screen.getAllByText("Ch 4")).toHaveLength(1);
    expect(screen.getAllByText("Ch 3")).toHaveLength(1);
    expect(screen.getAllByText("Ch 2")).toHaveLength(1);
    expect(
      StyleSheet.flatten(
        screen.getByTestId("continue-stack-layer-front").props.style,
      ),
    ).toMatchObject({
      transform: [{ translateX: -8 }, { rotate: "-8deg" }],
    });
    expect(
      StyleSheet.flatten(
        screen.getByTestId("continue-stack-layer-back").props.style,
      ),
    ).toMatchObject({
      transform: [{ translateX: 8 }, { rotate: "8deg" }],
    });
    expect(screen.getByText("+2")).toBeTruthy();
    expect(resolveCoverUri).toHaveBeenCalledTimes(3);
  });

  it("allocates enough horizontal space for each visible fan", () => {
    const twoCards = [continueItem(2), continueItem(1)];
    const threeCards = [continueItem(3), continueItem(2), continueItem(1)];

    expect(
      getContinueCardSlotWidth(
        { ...twoCards[0], stackedItems: twoCards, stackCount: 2 },
        165,
      ),
    ).toBe(221);
    expect(
      getContinueCardSlotWidth(
        {
          ...twoCards[0],
          stackedItems: twoCards,
          stackCount: 2,
          stackTransition: "completed_to_next",
        },
        165,
      ),
    ).toBe(189);
    expect(
      getContinueCardSlotWidth(
        { ...threeCards[0], stackedItems: threeCards, stackCount: 3 },
        165,
      ),
    ).toBe(261);
    expect(getContinueCardSlotWidth(continueItem(1), 165)).toBe(165);
  });

  it("keeps stacked and single card titles on the same baseline", () => {
    const chapters = [continueItem(2), continueItem(1)];

    render(
      <>
        <ContinueCardCopyMobile item={continueItem(3)} />
        <ContinueCardCopyMobile
          item={{
            ...chapters[0],
            stackedItems: chapters,
            stackCount: chapters.length,
          }}
        />
      </>,
    );

    const copyStyles = screen
      .getAllByTestId("continue-card-copy")
      .map((copy) => StyleSheet.flatten(copy.props.style));
    expect(copyStyles).toHaveLength(2);
    expect(copyStyles[0]).toMatchObject({ marginTop: 8, minHeight: 40 });
    expect(copyStyles[1]).toMatchObject({ marginTop: 8, minHeight: 40 });
  });

  it("uses the normal cover path for a single item", () => {
    render(
      <StackedContinueCardMobile
        isActive
        item={continueItem(1)}
        recyclingKey="book-single"
        resolveCoverUri={(uri) => uri}
        toneIndex={1}
      />,
    );

    expect(screen.queryByTestId("stacked-continue-card")).toBeNull();
    expect(screen.getByText("Reading")).toBeTruthy();
    expect(screen.getByText("Ch 1")).toBeTruthy();
    expect(screen.queryByText("+0")).toBeNull();
  });

  it("shows Comic without the redundant Visual Reading badge", () => {
    render(
      <StackedContinueCardMobile
        isActive
        item={{
          id: "comic:panels",
          sourceType: "comic",
          title: "Panels",
          type: "Visual Reading",
          subtitle: "Page 4/20",
          modeBadge: "Comic",
          coverGlyph: "PA",
          coverImage: "https://example.com/panels.jpg",
          path: "/comic/panels",
          icon: Icon,
        }}
        recyclingKey="comic-single"
        resolveCoverUri={(uri) => uri}
        toneIndex={1}
      />,
    );

    expect(screen.queryByText("Visual Reading")).toBeNull();
    expect(screen.getByText("Comic")).toBeTruthy();
  });
});
