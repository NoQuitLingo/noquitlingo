import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { BookOpen, ListTree, Play } from "lucide-react";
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
  {
    id: "resume-last",
    title: "Resume Last Chapter",
    description: "Return to the latest sentence-study session.",
    path: "/sentence-study?source_id=book-one:chapter:4",
    icon: Play,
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
  it("keeps the icon-only back action in the loaded source header", () => {
    const onBack = vi.fn();

    render(<SourceDetailPanel {...defaultProps} onBack={onBack} />);

    const backButton = screen.getByRole("button", {
      name: "Back to Sources",
    });
    const header = screen
      .getByRole("heading", { name: "A Better Book Page" })
      .closest("header");

    expect(header).not.toBeNull();
    expect(backButton.closest("header")).toBeNull();
    expect(
      within(header as HTMLElement).getByRole("heading", {
        name: "A Better Book Page",
      }),
    ).toBeVisible();
    const secondary = screen.getByTestId("source-detail-secondary");
    expect(secondary).toBeVisible();
    expect(secondary.parentElement).toBe(header);
    expect(screen.queryByText("Back to Sources")).not.toBeInTheDocument();

    fireEvent.click(backButton);

    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("keeps missing-source navigation in a collection context header", () => {
    render(
      <SourceDetailPanel
        {...defaultProps}
        activeSource={null}
        sourceModes={[]}
      />,
    );

    const backButton = screen.getByRole("button", {
      name: "Back to Sources",
    });
    const header = backButton.closest("header");

    expect(header).not.toBeNull();
    expect(
      within(header as HTMLElement).getByRole("heading", { name: "Reading" }),
    ).toBeVisible();
    expect(screen.getByText("Source not found")).toBeVisible();
    expect(screen.queryByText("Back to Sources")).not.toBeInTheDocument();
  });

  it("renders Book Jacket with an animated, hover-expandable Resume dock", () => {
    vi.useFakeTimers();
    const onNavigateMode = vi.fn();
    render(
      <SourceDetailPanel {...defaultProps} onNavigateMode={onNavigateMode} />,
    );

    expect(screen.getByTestId("source-detail-hero")).toBeVisible();
    expect(screen.getByTestId("source-detail-cover")).toBeVisible();
    expect(screen.getByTestId("source-detail-copy")).toBeVisible();
    expect(
      screen.getByRole("heading", { name: "A Better Book Page" }),
    ).toBeVisible();

    const modePicker = screen.getByTestId("source-mode-picker");
    expect(modePicker).toHaveTextContent("2 modes");
    expect(
      within(modePicker).queryByRole("button", {
        name: /Resume Last Chapter/i,
      }),
    ).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: /Sentence Mastery/i }));
    expect(onNavigateMode).toHaveBeenCalledWith(
      "/sentence-study?book_id=book-one",
    );

    const resumeDockFrame = screen.getByTestId("source-resume-dock-frame");
    const resumeDock = screen.getByTestId("source-resume-dock");
    expect(resumeDockFrame).toHaveClass("max-w-6xl", "lg:px-10");
    expect(resumeDock).toHaveClass("h-12", "w-[260px]", "max-w-full");
    expect(resumeDock).not.toHaveClass("h-[60px]", "w-[350px]");
    expect(resumeDock).toHaveAttribute("data-expanded", "true");
    expect(resumeDock.querySelector(".lucide-arrow-right")).toBeNull();
    expect(resumeDock.querySelector(".lucide-x")).toBeNull();

    fireEvent.click(resumeDock);
    expect(onNavigateMode).toHaveBeenCalledWith(
      "/sentence-study?source_id=book-one:chapter:4",
    );

    act(() => {
      vi.advanceTimersByTime(1600);
    });
    expect(resumeDock).toHaveAttribute("data-expanded", "false");

    fireEvent.mouseEnter(resumeDock);
    expect(resumeDock).toHaveAttribute("data-expanded", "true");
    fireEvent.mouseLeave(resumeDock);
    expect(resumeDock).toHaveAttribute("data-expanded", "false");
    vi.useRealTimers();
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
    expect(screen.queryByTestId("source-resume-dock")).toBeNull();
  });
});
