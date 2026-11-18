import "@testing-library/jest-dom/vitest";
import type { ComponentProps } from "react";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import type { PodcastPlaylist } from "../../utils/podcastPlaylists";
import PodcastPlaylistRailRow from "./PodcastPlaylistRailRow";

vi.mock("./PodcastArtworkImage", () => ({
  default: ({
    src,
    alt = "",
    onError,
  }: {
    src: string;
    alt?: string;
    onError?: () => void;
  }) => <img src={src} alt={alt} onError={onError} />,
}));

const playlist: PodcastPlaylist = {
  id: "daily-shadowing",
  name: "Daily Shadowing",
  createdAt: "2026-07-01T08:00:00Z",
  updatedAt: "2026-07-02T08:00:00Z",
  items: [
    { episodeId: 101, addedAt: "2026-07-01T08:00:00Z" },
    { episodeId: 102, addedAt: "2026-07-01T08:05:00Z" },
  ],
};

function renderRow(
  overrides: Partial<ComponentProps<typeof PodcastPlaylistRailRow>> = {},
) {
  const props: ComponentProps<typeof PodcastPlaylistRailRow> = {
    isDeleting: false,
    isPlaybackDisabled: false,
    isPlaying: false,
    onDeletePlaylist: vi.fn(),
    onOpenPlaylist: vi.fn(),
    onPlayFromTop: vi.fn(),
    onRenamePlaylist: vi.fn().mockResolvedValue(undefined),
    playlist,
    ...overrides,
  };
  return { props, ...render(<PodcastPlaylistRailRow {...props} />) };
}

describe("PodcastPlaylistRailRow", () => {
  it("opens the playlist from the desktop cover and plays only from its separate control", async () => {
    const user = userEvent.setup();
    const { props, container } = renderRow();

    expect(screen.getByText("2")).toBeInTheDocument();

    await user.click(container.firstElementChild as HTMLElement);
    await user.click(screen.getByRole("button", { name: "Daily Shadowing" }));
    await user.click(
      screen.getByRole("button", { name: "Open playlist Daily Shadowing" }),
    );
    expect(props.onOpenPlaylist).toHaveBeenCalledTimes(3);
    expect(props.onPlayFromTop).not.toHaveBeenCalled();

    const [mobilePlay, desktopPlay] = screen.getAllByRole("button", {
      name: "Play playlist Daily Shadowing from top",
    });
    expect(mobilePlay).toHaveClass("lg:hidden");
    expect(desktopPlay).toHaveClass(
      "lg:flex",
      "bottom-3",
      "-end-3",
      "border-border-default",
      "bg-surface-inverse/65",
      "backdrop-blur-sm",
    );
    expect(container.querySelector('[class*="group/cover"]')).toContainElement(
      desktopPlay,
    );
    expect(desktopPlay).toHaveAttribute("title", "Play from top");
    expect(desktopPlay).not.toHaveTextContent("Play from top");
    await user.click(desktopPlay);
    expect(props.onPlayFromTop).toHaveBeenCalledWith(playlist);
    expect(props.onOpenPlaylist).toHaveBeenCalledTimes(3);
  });

  it("requires an inline icon confirmation before deleting", async () => {
    const user = userEvent.setup();
    const { props } = renderRow();

    const [desktopDelete, mobileDelete] = screen.getAllByRole("button", {
      name: "Delete playlist Daily Shadowing",
    });
    expect(desktopDelete).toHaveClass("lg:flex", "bg-transparent");
    expect(desktopDelete.querySelector("svg.lucide-x")).toBeInTheDocument();
    expect(mobileDelete).toHaveClass("lg:hidden");

    await user.click(desktopDelete);
    expect(props.onDeletePlaylist).not.toHaveBeenCalled();

    const [desktopConfirm] = screen.getAllByRole("button", {
      name: "Confirm delete playlist Daily Shadowing",
    });
    expect(desktopConfirm).toHaveClass(
      "bg-transparent",
      "text-status-error-fg",
    );

    await user.click(desktopConfirm);
    expect(props.onDeletePlaylist).toHaveBeenCalledWith(playlist);
    expect(props.onOpenPlaylist).not.toHaveBeenCalled();
  });

  it("cancels a pending deletion when clicking elsewhere instead of confirming", async () => {
    const user = userEvent.setup();
    const { props } = renderRow();
    const [desktopDelete] = screen.getAllByRole("button", {
      name: "Delete playlist Daily Shadowing",
    });

    await user.click(desktopDelete);
    await user.click(screen.getByText("2"));
    expect(props.onDeletePlaylist).not.toHaveBeenCalled();
    expect(props.onOpenPlaylist).not.toHaveBeenCalled();
    expect(desktopDelete).toHaveAttribute(
      "aria-label",
      "Delete playlist Daily Shadowing",
    );

    await user.click(desktopDelete);
    await user.click(
      screen.getByRole("button", { name: "Open playlist Daily Shadowing" }),
    );
    expect(props.onOpenPlaylist).not.toHaveBeenCalled();
    expect(desktopDelete).toHaveAttribute(
      "aria-label",
      "Delete playlist Daily Shadowing",
    );

    await user.click(desktopDelete);
    await user.click(document.body);
    expect(desktopDelete).toHaveAttribute(
      "aria-label",
      "Delete playlist Daily Shadowing",
    );

    await user.click(desktopDelete);
    await user.keyboard("{Escape}");
    expect(desktopDelete).toHaveAttribute(
      "aria-label",
      "Delete playlist Daily Shadowing",
    );
    expect(props.onDeletePlaylist).not.toHaveBeenCalled();
  });

  it("edits and confirms the playlist name inline", async () => {
    const user = userEvent.setup();
    const { props } = renderRow();

    const renameButton = screen.getByRole("button", {
      name: "Rename playlist Daily Shadowing",
    });
    expect(renameButton).toHaveClass(
      "opacity-0",
      "group-hover/row:opacity-100",
      "hover:text-action-primary-bg",
      "lg:static",
    );
    expect(renameButton).not.toHaveClass("hover:bg-surface-raisedHover");
    const titleButton = screen.getByRole("button", {
      name: "Open playlist Daily Shadowing",
    });
    expect(titleButton.nextElementSibling).toBe(renameButton);
    expect(renameButton.nextElementSibling).toBe(
      screen.getAllByRole("button", {
        name: "Delete playlist Daily Shadowing",
      })[0],
    );
    expect(titleButton.previousElementSibling).toHaveAttribute(
      "aria-hidden",
      "true",
    );
    expect(titleButton.previousElementSibling).toHaveClass("lg:w-14");

    await user.click(renameButton);
    const nameInput = screen.getByRole("textbox", {
      name: "Playlist name for Daily Shadowing",
    });
    expect(nameInput).toHaveFocus();
    expect(nameInput).toHaveValue("Daily Shadowing");

    await user.clear(nameInput);
    await user.type(nameInput, "Morning Focus");
    await user.click(
      screen.getByRole("button", {
        name: "Confirm rename playlist Daily Shadowing",
      }),
    );

    expect(props.onRenamePlaylist).toHaveBeenCalledWith(
      playlist,
      "Morning Focus",
    );
    expect(props.onOpenPlaylist).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("textbox", {
        name: "Playlist name for Daily Shadowing",
      }),
    ).not.toBeInTheDocument();
  });

  it("cancels inline editing when clicking outside the name editor", async () => {
    const user = userEvent.setup();
    const { props } = renderRow();

    await user.click(
      screen.getByRole("button", {
        name: "Rename playlist Daily Shadowing",
      }),
    );
    const nameInput = screen.getByRole("textbox", {
      name: "Playlist name for Daily Shadowing",
    });
    await user.clear(nameInput);
    await user.type(nameInput, "Discard this name");
    await user.click(screen.getByText("2"));

    expect(props.onRenamePlaylist).not.toHaveBeenCalled();
    expect(props.onOpenPlaylist).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("textbox", {
        name: "Playlist name for Daily Shadowing",
      }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Open playlist Daily Shadowing" }),
    ).toBeInTheDocument();
  });

  it("keeps an empty playlist aligned while disabling playback", () => {
    renderRow({ playlist: { ...playlist, items: [] } });

    expect(
      screen.getByRole("button", {
        name: "No episodes in playlist Daily Shadowing",
      }),
    ).toBeDisabled();
    expect(
      screen.getAllByRole("button", {
        name: "Play playlist Daily Shadowing from top",
      })[0],
    ).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Daily Shadowing" }),
    ).toBeEnabled();
    expect(screen.getByText("0")).toBeInTheDocument();
  });

  it("renders real podcast covers in the fanned stack", () => {
    const { container } = renderRow({
      coverImageUrls: [
        "https://media.test/front.jpg",
        "https://media.test/middle.jpg",
        "https://media.test/back.jpg",
      ],
    });

    expect(
      container.querySelector('img[src="https://media.test/front.jpg"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('img[src="https://media.test/middle.jpg"]'),
    ).not.toBeNull();
    expect(
      container.querySelector('img[src="https://media.test/back.jpg"]'),
    ).not.toBeNull();
    expect(
      container.querySelectorAll("[data-playlist-cover-layer]"),
    ).toHaveLength(3);
  });

  it("animates the cover stack from the whole row hover group", () => {
    const { container } = renderRow({
      coverImageUrls: [
        "https://media.test/front.jpg",
        "https://media.test/middle.jpg",
        "https://media.test/back.jpg",
      ],
    });

    expect(container.firstElementChild).toHaveClass("group/row");
    expect(container.querySelector('[class*="group/cover"]')).toHaveClass(
      "group-hover/row:scale-105",
    );
    expect(
      container.querySelector('[data-playlist-cover-layer="back"]'),
    ).toHaveClass("group-hover/row:-translate-x-1");
    expect(
      container.querySelector('[data-playlist-cover-layer="front"]'),
    ).toHaveClass("group-hover/row:-translate-y-0.5");
  });

  it("renders only the available cover layers without empty placeholders", () => {
    const { container, rerender } = renderRow({
      coverImageUrls: ["https://media.test/only.jpg"],
    });

    expect(
      container.querySelectorAll("[data-playlist-cover-layer]"),
    ).toHaveLength(1);

    rerender(
      <PodcastPlaylistRailRow
        isDeleting={false}
        isPlaybackDisabled={false}
        isPlaying={false}
        onDeletePlaylist={vi.fn()}
        onOpenPlaylist={vi.fn()}
        onPlayFromTop={vi.fn()}
        onRenamePlaylist={vi.fn().mockResolvedValue(undefined)}
        playlist={playlist}
        coverImageUrls={[
          "https://media.test/one.jpg",
          "https://media.test/two.jpg",
        ]}
      />,
    );

    expect(
      container.querySelectorAll("[data-playlist-cover-layer]"),
    ).toHaveLength(2);
    expect(
      container.querySelector('[data-playlist-cover-layer="middle"]'),
    ).toHaveClass("left-2", "-rotate-6");
    expect(
      container.querySelector('[data-playlist-cover-layer="front"]'),
    ).toHaveClass("right-2", "rotate-6");
  });
});
