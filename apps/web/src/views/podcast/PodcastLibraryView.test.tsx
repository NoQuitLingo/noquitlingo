// @vitest-environment jsdom

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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
  afterEach(cleanup);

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

  it("limits concurrent artwork requests so podcast navigation stays responsive", async () => {
    mocks.getSubscriptions.mockResolvedValue(
      Array.from({ length: 8 }, (_, index) => ({
        author: `Host ${index}`,
        episode_count: index + 1,
        id: index + 1,
        image_url: `https://example.com/podcast-${index}.jpg`,
        title: `Library Podcast ${index}`,
      })),
    );

    const { container } = render(
      <MemoryRouter>
        <PodcastLibraryView />
      </MemoryRouter>,
    );

    await screen.findByText("8 subscriptions");

    await waitFor(() => {
      expect(container.querySelectorAll("img[src]")).toHaveLength(3);
    });

    const initiallyLoadedUrls = Array.from(
      container.querySelectorAll<HTMLImageElement>("img[src]"),
      (image) => image.src,
    );
    fireEvent.load(container.querySelector("img[src]") as HTMLImageElement);

    await waitFor(() => {
      const currentUrls = Array.from(
        container.querySelectorAll<HTMLImageElement>("img[src]"),
        (image) => image.src,
      );
      expect(currentUrls).toHaveLength(4);
      expect(currentUrls).not.toEqual(initiallyLoadedUrls);
    });
  });
});
