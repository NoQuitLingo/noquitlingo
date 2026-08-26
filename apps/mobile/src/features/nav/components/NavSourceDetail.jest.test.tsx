import React from "react";
import { Animated, StyleSheet } from "react-native";
import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { NavSourceDetail, NavSourceResumeDock } from "./NavSourceDetail";
import { FLOATING_TAB_BAR_HEIGHT } from "../../../navigation/tabBarStyle";
import type { LearningMode, SourceCard } from "../navTypes";

const Icon = () => null;

const source: SourceCard = {
  id: "epub:book-one",
  sourceType: "epub",
  itemId: "book-one",
  collectionId: "reading",
  title: "A Better Book Page",
  subtitle: "Local EPUB Library",
  summary: "A responsive book detail view with focused learning choices.",
  stat: "9/67 active",
  coverGlyph: "AB",
  coverImage: "https://example.com/book.jpg",
  toneIndex: 2,
};

const modes: LearningMode[] = [
  {
    id: "reading",
    title: "Immersive Reading",
    description: "Read with inline learning support.",
    path: "/reading?book_id=book-one",
    icon: Icon,
  },
  {
    id: "sentence-study",
    title: "Sentence Mastery",
    description: "Study the book one sentence at a time.",
    path: "/sentence-study?book_id=book-one",
    icon: Icon,
  },
  {
    id: "resume-last",
    title: "Resume Last Chapter",
    description: "Return to the latest sentence-study session.",
    path: "/sentence-study?source_id=book-one:chapter:4",
    icon: Icon,
  },
];

describe("NavSourceDetail", () => {
  it("renders Book Jacket with Resume excluded from study modes", () => {
    const onOpenMode = jest.fn();
    render(
      <NavSourceDetail
        collectionTitle="Reading Sources"
        epubDetailLoading={false}
        onOpenMode={onOpenMode}
        resolveCoverUri={(uri) => uri}
        source={source}
        sourceModes={modes}
      />,
    );

    expect(screen.getByTestId("nav-source-detail-hero")).toBeTruthy();
    expect(screen.getByTestId("nav-source-detail-cover")).toBeTruthy();
    expect(
      screen.getByTestId("nav-source-detail-hero-stack").props.style,
    ).toMatchObject({
      alignItems: "center",
    });
    const title = screen.getByTestId("nav-source-detail-title");
    expect(title).toHaveTextContent("A Better Book Page");
    expect(StyleSheet.flatten(title.props.style)).toMatchObject({
      fontSize: 22,
      lineHeight: 28,
    });
    expect(screen.getByTestId("nav-source-detail-metadata")).toHaveTextContent(
      "Local EPUB Library · epub · 9/67 active",
    );
    expect(screen.queryByText(source.summary)).toBeNull();
    expect(screen.getByTestId("nav-source-detail-copy")).toBeTruthy();
    expect(screen.getByText("2 modes")).toBeTruthy();
    expect(screen.queryByTestId("nav-source-mode-resume-last")).toBeNull();

    fireEvent.press(screen.getByLabelText("Sentence Mastery"));
    expect(onOpenMode).toHaveBeenCalledWith(modes[1]);
  });

  it("animates Resume collapse and opens the chapter from either state", () => {
    jest.useFakeTimers();
    const animationSpy = jest.spyOn(Animated, "timing");
    const onOpenMode = jest.fn();
    render(
      <NavSourceResumeDock onOpenMode={onOpenMode} resumeMode={modes[2]} />,
    );

    expect(screen.queryByTestId("nav-source-resume-dock-collapse")).toBeNull();
    expect(
      StyleSheet.flatten(
        screen.getByTestId("nav-source-resume-dock-motion").props.style,
      ),
    ).toMatchObject({ bottom: FLOATING_TAB_BAR_HEIGHT + 16 });
    fireEvent.press(screen.getByTestId("nav-source-resume-dock"));
    expect(onOpenMode).toHaveBeenLastCalledWith(modes[2]);

    act(() => {
      jest.advanceTimersByTime(1600);
    });

    expect(screen.queryByTestId("nav-source-resume-dock")).toBeNull();
    expect(animationSpy).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        duration: 280,
        toValue: 1,
        useNativeDriver: false,
      }),
    );
    fireEvent.press(screen.getByTestId("nav-source-resume-dock-collapsed"));
    expect(onOpenMode).toHaveBeenCalledTimes(2);
    expect(onOpenMode).toHaveBeenLastCalledWith(modes[2]);
    animationSpy.mockRestore();
    jest.useRealTimers();
  });

  it("replaces mode choices with a durable source error", () => {
    render(
      <NavSourceDetail
        collectionTitle="Reading Sources"
        epubDetailLoading={false}
        onOpenMode={jest.fn()}
        resolveCoverUri={(uri) => uri}
        source={{
          ...source,
          isProblem: true,
          problemText: "The EPUB index could not be loaded.",
        }}
        sourceModes={modes}
      />,
    );

    expect(
      screen.getByText("The EPUB index could not be loaded."),
    ).toBeTruthy();
    expect(screen.queryByTestId("nav-source-mode-picker")).toBeNull();
  });
});
