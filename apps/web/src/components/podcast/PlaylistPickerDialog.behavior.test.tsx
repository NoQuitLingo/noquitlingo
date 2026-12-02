import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { ApiError } from "@lumoralingo/api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { ToastProvider, useToast } from "../ui";
import {
  addEpisodeToPlaylist,
  createPlaylist,
  getPlaylists,
  type PodcastPlaylist,
} from "../../utils/podcastPlaylists";
import PlaylistPickerDialog from "./PlaylistPickerDialog";

vi.mock("../../utils/podcastPlaylists", () => ({
  addEpisodeToPlaylist: vi.fn(),
  createPlaylist: vi.fn(),
  getPlaylists: vi.fn(),
}));
vi.mock("../../utils/actionFailureReporting", () => ({
  reportWebActionFailure: vi.fn(),
}));

const playlist: PodcastPlaylist = {
  id: "new-list",
  name: "Study queue",
  createdAt: "2026-09-17T00:00:00Z",
  updatedAt: "2026-09-17T00:00:00Z",
  items: [],
};

function UnrelatedNoticeButton() {
  const { addToast } = useToast();
  return (
    <button onClick={() => addToast("Other notice")}>Show other notice</button>
  );
}

function openPicker() {
  const onClose = vi.fn();
  render(
    <ToastProvider>
      <UnrelatedNoticeButton />
      <PlaylistPickerDialog isOpen episodeId={42} onClose={onClose} />
    </ToastProvider>,
  );
  const notices = within(screen.getByRole("region", { name: "Notifications" }));
  return { onClose, notices };
}

function createAndAdd() {
  fireEvent.change(screen.getByPlaceholderText("Playlist name"), {
    target: { value: playlist.name },
  });
  fireEvent.click(screen.getByRole("button", { name: "Create and add" }));
}

describe("creating a playlist from the episode picker", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.mocked(getPlaylists)
      .mockResolvedValueOnce([])
      .mockResolvedValue([playlist]);
    vi.mocked(createPlaylist).mockResolvedValue(playlist);
  });

  it.each([
    {
      error: new ApiError(404, "Episode not found"),
      notice: "Couldn’t add the episode. Try again later.",
    },
    {
      error: new TypeError("Failed to fetch"),
      notice: "Check the playlist for this episode.",
    },
  ])(
    "keeps a confirmed creation when the add returns $notice",
    async ({ error, notice }) => {
      let finishInitialRead!: (playlists: PodcastPlaylist[]) => void;
      vi.mocked(getPlaylists)
        .mockReset()
        .mockReturnValueOnce(
          new Promise((resolve) => {
            finishInitialRead = resolve;
          }),
        )
        .mockResolvedValueOnce([playlist]);
      let rejectAdd!: (error: unknown) => void;
      vi.mocked(addEpisodeToPlaylist).mockReturnValueOnce(
        new Promise((_, reject) => {
          rejectAdd = reject;
        }),
      );
      const { onClose, notices } = openPicker();
      fireEvent.click(
        screen.getByRole("button", { name: "Show other notice" }),
      );
      createAndAdd();

      await notices.findByText("Playlist created");
      await act(async () => finishInitialRead([]));
      expect(screen.getByRole("button", { name: /Study queue/ })).toBeVisible();
      expect(addEpisodeToPlaylist).toHaveBeenCalledWith(
        playlist.id,
        42,
        undefined,
        undefined,
      );
      await act(async () => rejectAdd(error));

      expect(notices.getByText(notice)).toBeVisible();
      expect(notices.queryByText("Playlist created")).toBeNull();
      expect(notices.getByText("Other notice")).toBeVisible();
      expect(screen.getByRole("button", { name: /Study queue/ })).toBeEnabled();
      expect(
        screen.getByRole("button", { name: "Create and add" }),
      ).toBeDisabled();
      expect(onClose).not.toHaveBeenCalled();
    },
  );

  it("keeps the confirmed add success even if reloading the playlist list fails", async () => {
    vi.mocked(getPlaylists)
      .mockReset()
      .mockResolvedValueOnce([])
      .mockRejectedValueOnce(new Error("List reload failed"));
    vi.mocked(addEpisodeToPlaylist).mockResolvedValueOnce({
      ...playlist,
      items: [{ episodeId: 42, addedAt: playlist.createdAt }],
    });
    const { notices, onClose } = openPicker();
    expect(screen.queryByText("Existing Playlists")).toBeNull();
    expect(
      screen.queryByText("No playlists yet. Create one above."),
    ).toBeNull();
    createAndAdd();

    expect(await notices.findByText("Added to Study queue")).toBeVisible();
    expect(onClose).toHaveBeenCalledOnce();
    expect(notices.queryByRole("alert")).toBeNull();
  });
});
