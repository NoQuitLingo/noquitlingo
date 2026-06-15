import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import SourceLibraryView from "./SourceLibraryView";

const sourcesApiMocks = vi.hoisted(() => ({
  getLocalSourceLibrary: vi.fn(),
  listDownloads: vi.fn(),
  openItem: vi.fn(),
}));

const routerMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
}));

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useNavigate: () => routerMocks.navigate,
  };
});

vi.mock("@lumoralingo/api", () => ({
  sourcesApi: sourcesApiMocks,
}));

vi.mock("../components/layout/AppTopNav", () => ({
  default: () => <nav aria-label="Primary navigation" />,
}));

describe("SourceLibraryView", () => {
  beforeEach(() => {
    sourcesApiMocks.getLocalSourceLibrary.mockReset();
    sourcesApiMocks.listDownloads.mockReset();
    sourcesApiMocks.openItem.mockReset();
    routerMocks.navigate.mockReset();

    sourcesApiMocks.listDownloads.mockResolvedValue({ items: [] });
    sourcesApiMocks.openItem.mockResolvedValue({ path: "/reading", query: { book_id: "local-book" } });
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValue({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          items: [
            {
              item_db_id: 11,
              item_id: "local-book",
              title: "Local Book",
              item_type: "book",
              mode_capabilities: { reading: "native", sentence_study: "native" },
              resources: { native: [{ download_url: "/local-book.epub" }] },
            },
          ],
        },
        {
          source_id: "remote-reading",
          source_type: "reading",
          title: "Remote Reading",
          summary: "Remote books",
          items: [],
        },
        {
          source_id: "builtin:visual-reading:local",
          source_type: "visual-reading",
          title: "Local Comic Library",
          summary: "Local comics",
          items: [
            {
              item_db_id: 13,
              item_id: "comic-one",
              title: "Comic One",
              item_type: "comic_book",
              mode_capabilities: {},
            },
          ],
        },
        {
          source_id: "builtin:audiobook:local",
          source_type: "audiobook",
          title: "Local Audiobook Library",
          summary: "Local audiobooks",
          items: [
            {
              item_db_id: 12,
              item_id: "audio-book",
              title: "Audio Book",
              item_type: "audiobook_book",
              mode_capabilities: { audiobook_casual: "native" },
            },
          ],
        },
      ],
    });
  });

  it("shows a builtin source selector and switches between builtin item shelves", async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={["/sources"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: "Local Library" })).toBeVisible();
    expect(screen.getAllByText("Local Book").length).toBeGreaterThan(0);

    const sourceSwitcher = screen.getByRole("group", { name: /source shelves/i });
    expect(sourceSwitcher).toBeVisible();
    expect(sourceSwitcher.className).not.toContain("grid-cols-3");
    expect(screen.queryByRole("tablist", { name: /source shelves/i })).not.toBeInTheDocument();

    const booksButton = screen.getByRole("button", { name: /books/i });
    expect(booksButton).toBeVisible();
    expect(booksButton).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: /comics/i })).toBeVisible();
    expect(screen.getByRole("button", { name: /audio/i })).toBeVisible();
    expect(screen.queryByText(/ready/i)).not.toBeInTheDocument();
    expect(screen.queryByText("Remote Reading")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /comics/i }));
    await waitFor(() =>
      expect(screen.getAllByText("Comic One").length).toBeGreaterThan(0),
    );
    expect(screen.queryByText("Local Book")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /audio/i }));
    await waitFor(() =>
      expect(screen.getAllByText("Audio Book").length).toBeGreaterThan(0),
    );
    expect(screen.queryByText("Comic One")).not.toBeInTheDocument();
  });

  it("opens a collection-style detail page from a library item", async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={["/sources"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText("Local Book")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Open In")).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/downloaded|local source/i)).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Reading" })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Open Local Book details" }));

    expect(screen.getByRole("button", { name: /back to library/i })).toBeVisible();
    expect(screen.getByRole("heading", { name: "Study Modes" })).toBeVisible();
    await user.click(screen.getByRole("button", { name: /Sentence Study/i }));

    expect(sourcesApiMocks.openItem).toHaveBeenCalledWith(11, "sentence_study");
    await waitFor(() =>
      expect(routerMocks.navigate).toHaveBeenCalledWith("/reading?book_id=local-book"),
    );
  });

  it("opens local comic items directly in the visual reader", async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={["/sources"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    await screen.findByRole("heading", { name: "Local Library" });
    await user.click(screen.getByRole("button", { name: /comics/i }));
    await user.click(screen.getByRole("button", { name: "Open Comic One" }));

    expect(sourcesApiMocks.openItem).not.toHaveBeenCalledWith(13, expect.anything());
    expect(routerMocks.navigate).toHaveBeenCalledWith("/comic/comic-one");
    expect(screen.queryByRole("heading", { name: "Study Modes" })).not.toBeInTheDocument();
  });
});
