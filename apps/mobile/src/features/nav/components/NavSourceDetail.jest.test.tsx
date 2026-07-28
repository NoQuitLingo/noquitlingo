import React from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";

import { NavSourceDetail } from "./NavSourceDetail";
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
  stat: "12 chapters",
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
];

describe("NavSourceDetail", () => {
  it("renders a horizontal book hero and full-width mode choices", () => {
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
    expect(screen.getByText("2 modes")).toBeTruthy();

    fireEvent.press(screen.getByLabelText("Sentence Mastery"));
    expect(onOpenMode).toHaveBeenCalledWith(modes[1]);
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
