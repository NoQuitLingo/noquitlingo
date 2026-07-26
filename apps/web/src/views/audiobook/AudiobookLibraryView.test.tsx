// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  listAudiobooks: vi.fn(),
}));

vi.mock("../../api/audiobook", () => ({
  listAudiobooks: mocks.listAudiobooks,
}));

import AudiobookLibraryView from "./AudiobookLibraryView";

describe("AudiobookLibraryView card actions", () => {
  afterEach(cleanup);

  beforeEach(() => {
    vi.clearAllMocks();
    window.localStorage.clear();
    mocks.listAudiobooks.mockResolvedValue([
      {
        id: "alice",
        title: "Alice's Adventures",
        author: "Lewis Carroll",
        track_count: 3,
        transcript_status: "completed",
      },
    ]);
  });

  it("keeps the primary card action and desktop controls as sibling buttons", async () => {
    const { container } = render(
      <MemoryRouter>
        <AudiobookLibraryView />
      </MemoryRouter>,
    );

    const openButton = await screen.findByRole("button", {
      name: "Open audiobook Alice's Adventures",
    });
    const favoriteButton = screen.getByRole("button", {
      name: "Add Alice's Adventures to favorites",
    });
    const playButton = screen.getByRole("button", {
      name: "Play Alice's Adventures",
    });

    expect(container.querySelector("button button")).toBeNull();
    expect(openButton.contains(favoriteButton)).toBe(false);
    expect(openButton.contains(playButton)).toBe(false);

    fireEvent.click(favoriteButton);
    expect(
      screen.getByRole("button", {
        name: "Remove Alice's Adventures from favorites",
      }),
    ).not.toBeNull();
  });
});
