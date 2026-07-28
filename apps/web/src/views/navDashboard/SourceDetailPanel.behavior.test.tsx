import { fireEvent, render, screen } from "@testing-library/react";
import { BookOpen, ListTree } from "lucide-react";
import { describe, expect, it, vi } from "vitest";

import { SourceDetailPanel } from "./SourceDetailPanel";
import type { LearningMode, SourceCard } from "./types";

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
  coverTone:
    "from-action-primary-bg/20 via-action-secondary-bg/20 to-status-info-fg/20",
  coverImage: "https://example.com/book.jpg",
};

const modes: LearningMode[] = [
  {
    id: "reading",
    title: "Immersive Reading",
    description: "Read with inline learning support.",
    path: "/reading?book_id=book-one",
    icon: BookOpen,
  },
  {
    id: "sentence-study",
    title: "Sentence Mastery",
    description: "Study the book one sentence at a time.",
    path: "/sentence-study?book_id=book-one",
    icon: ListTree,
  },
];

const defaultProps = {
  activeSource: source,
  collectionTitle: "Reading",
  error: null,
  LoadingSkeleton: () => <div>Loading</div>,
  loading: false,
  onBack: vi.fn(),
  onNavigateMode: vi.fn(),
  onRetry: vi.fn(),
  sourceModes: modes,
  sourcesLoaded: true,
};

describe("SourceDetailPanel", () => {
  it("renders the redesigned responsive hero and compact mode picker", () => {
    const onNavigateMode = vi.fn();
    render(
      <SourceDetailPanel {...defaultProps} onNavigateMode={onNavigateMode} />,
    );

    expect(screen.getByTestId("source-detail-hero")).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "A Better Book Page" }),
    ).toBeVisible();
    expect(screen.getByTestId("source-mode-picker")).toHaveTextContent(
      "2 modes",
    );

    fireEvent.click(screen.getByRole("button", { name: /Sentence Mastery/i }));
    expect(onNavigateMode).toHaveBeenCalledWith(
      "/sentence-study?book_id=book-one",
    );
  });

  it("shows source failures without presenting unavailable modes", () => {
    render(
      <SourceDetailPanel
        {...defaultProps}
        activeSource={{
          ...source,
          isProblem: true,
          problemDetail: "The EPUB index could not be loaded.",
        }}
      />,
    );

    expect(
      screen.getByText("The EPUB index could not be loaded."),
    ).toBeVisible();
    expect(screen.queryByTestId("source-mode-picker")).toBeNull();
  });
});
