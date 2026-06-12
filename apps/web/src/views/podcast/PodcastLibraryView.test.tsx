// @vitest-environment jsdom

import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { coverOverlayActionMenuButtonClass } from "../shared/coverActionStyles";
import PodcastLibraryView from "./PodcastLibraryView";

const mocks = vi.hoisted(() => ({
  getSubscriptions: vi.fn(),
}));

vi.mock("../../api/podcast", () => ({
  exportOPML: vi.fn(),
  getSubscriptions: mocks.getSubscriptions,
  importOPMLStreaming: vi.fn(),
  unsubscribeFromPodcast: vi.fn(),
}));

vi.mock("../../components/podcast/PodcastLayout", () => ({
  default: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock("../../components/podcast/RecentlyPlayed", () => ({
  default: () => null,
}));

vi.mock("../../components/ui", () => ({
  Dialog: ({ children, isOpen }: { children: ReactNode; isOpen?: boolean }) =>
    isOpen ? <div>{children}</div> : null,
  DialogButton: ({ children, ...props }: { children: ReactNode }) => (
    <button {...props}>{children}</button>
  ),
  useToast: () => ({ addToast: vi.fn() }),
}));

vi.mock("../../utils/desktopBridge", () => ({
  isDesktopRuntime: () => false,
  pickFileFromDesktopDialog: vi.fn(),
  saveBlobWithDesktopDialog: vi.fn(),
  showDesktopNotification: vi.fn(),
}));

describe("PodcastLibraryView cover actions", () => {
  beforeEach(() => {
    mocks.getSubscriptions.mockResolvedValue([
      {
        author: "Host",
        episode_count: 3,
        id: 7,
        image_url: "https://example.com/podcast.jpg",
        title: "Library Podcast",
      },
    ]);
    window.localStorage.clear();
  });

  it("uses the shared translucent cover overlay style for podcast options", async () => {
    render(
      <MemoryRouter>
        <PodcastLibraryView />
      </MemoryRouter>,
    );

    const optionsButton = await screen.findByLabelText(
      "Podcast options for Library Podcast",
    );

    for (const className of coverOverlayActionMenuButtonClass.split(" ")) {
      expect(optionsButton.className).toContain(className);
    }

    fireEvent.click(optionsButton);

    expect(screen.getByRole("menu").className).toContain("bg-transparent");
    const closeButton = screen.getByLabelText(
      "Close podcast options for Library Podcast",
    );
    const unsubscribeButton = screen.getByLabelText(
      "Unsubscribe from Library Podcast",
    );

    for (const className of coverOverlayActionMenuButtonClass.split(" ")) {
      expect(closeButton.className).toContain(className);
      expect(unsubscribeButton.className).toContain(className);
    }
  });
});
