import React, { useState } from "react";
import { fireEvent, render, screen } from "@testing-library/react-native";
import type { LocalSourceLibrarySource } from "@lumoralingo/api";
import { SourceSelectorCard } from "./SourceSelectorCard";

jest.mock("lucide-react-native", () => ({
  BookOpen: () => null,
  Headphones: () => null,
  Images: () => null,
}));

function Navigation({
  sources = [],
}: {
  sources?: LocalSourceLibrarySource[];
}) {
  const [activeSourceId, setActiveSourceId] = useState("builtin:reading:local");
  return (
    <SourceSelectorCard
      activeSourceId={activeSourceId}
      sources={sources}
      onSelectSource={setActiveSourceId}
    />
  );
}

it("exposes all three selectable navigation buttons without directory data or invented counts", () => {
  render(<Navigation />);
  expect(screen.getByRole("button", { name: "Books" })).toBeSelected();
  expect(screen.getByRole("button", { name: "Comics" })).toBeEnabled();
  expect(screen.getByRole("button", { name: "Audio" })).toBeEnabled();
  expect(screen.queryByText("0")).toBeNull();

  fireEvent.press(screen.getByRole("button", { name: "Comics" }));
  expect(screen.getByRole("button", { name: "Comics" })).toBeSelected();
  fireEvent.press(screen.getByRole("button", { name: "Audio" }));
  expect(screen.getByRole("button", { name: "Audio" })).toBeSelected();
});

it("fills counts in the same navigation buttons without resetting an early selection", () => {
  const { rerender } = render(<Navigation />);
  const books = screen.getByRole("button", { name: "Books" });
  const comics = screen.getByRole("button", { name: "Comics" });
  fireEvent.press(comics);

  rerender(
    <Navigation
      sources={
        [
          {
            source_id: "builtin:reading:local",
            source_type: "reading",
            item_count: 12,
            items: [],
          },
          {
            source_id: "builtin:visual-reading:local",
            source_type: "visual-reading",
            item_count: 0,
            items: [],
          },
        ] as unknown as LocalSourceLibrarySource[]
      }
    />,
  );

  expect(screen.getByRole("button", { name: "Books shelf, 12 items" })).toBe(
    books,
  );
  expect(screen.getByRole("button", { name: "Comics shelf, 0 items" })).toBe(
    comics,
  );
  expect(comics).toBeSelected();
  expect(screen.getByText("12")).toBeTruthy();
  expect(screen.getByText("0")).toBeTruthy();
  expect(screen.getByRole("button", { name: "Audio" })).toBeEnabled();
});
