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

    await user.click(screen.getByRole("button", { name: /local epub library/i }));
    expect(screen.getByRole("button", { name: /local audiobook library/i })).toBeVisible();
    expect(screen.queryByRole("button", { name: /remote reading/i })).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /local audiobook library/i }));
    await waitFor(() =>
      expect(screen.getAllByText("Audio Book").length).toBeGreaterThan(0),
    );
    expect(screen.queryByText("Local Book")).not.toBeInTheDocument();
  });
});
