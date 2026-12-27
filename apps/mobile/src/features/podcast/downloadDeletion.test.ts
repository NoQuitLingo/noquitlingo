import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";

const { confirmMock } = vi.hoisted(() => ({
  confirmMock: vi.fn(),
}));

vi.mock("../../components/ui/nativeDialog", () => ({
  confirmNativeDialog: confirmMock,
}));

import { confirmPodcastDownloadDeletion } from "./downloadDeletion";

it("keeps direct file removal out of podcast screens and their shared detail row", () => {
  const surfaces = [
    "./screens/PodcastHomeScreen.tsx",
    "../../../app/podcast/player.tsx",
    "../../../app/podcast/[id].tsx",
    "../../../app/podcast/preview.tsx",
    "../../components/podcast/PodcastDetailView.tsx",
  ];
  expect(
    surfaces.filter((path) =>
      /\bdownloadService\s*\.\s*deleteDownload\b/.test(
        readFileSync(new URL(path, import.meta.url), "utf8"),
      ),
    ),
  ).toEqual([]);
});

describe("confirmPodcastDownloadDeletion", () => {
  it("asks for destructive confirmation before deleting a download", async () => {
    const onConfirm = vi.fn();
    confirmMock.mockResolvedValueOnce(true);

    await confirmPodcastDownloadDeletion({
      episodeTitle: "A useful episode",
      coverUri: "file:///episode.jpg",
      onConfirm,
    });

    expect(confirmMock).toHaveBeenCalledWith({
      title: { id: "podcast:player.download.deleteTitle" },
      message: {
        id: "podcast:player.download.deleteMessage",
        values: { title: "A useful episode" },
      },
      confirmLabel: { id: "common:actions.delete" },
      role: "destructive",
      coverUri: "file:///episode.jpg",
    });

    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("keeps distinct real covers in display order and ignores late approval after abort", async () => {
    const controller = new AbortController();
    const onConfirm = vi.fn();
    confirmMock.mockResolvedValueOnce(true);

    const decision = confirmPodcastDownloadDeletion({
      episodeTitle: "Saved",
      coverUris: [
        undefined,
        "   ",
        " file:///placeholder.jpg ",
        " file:///episode.jpg ",
        null,
        "file:///episode.jpg",
        "file:///feed.jpg",
      ],
      placeholderUri: "file:///placeholder.jpg",
      signal: controller.signal,
      onConfirm,
    });
    expect(confirmMock).toHaveBeenLastCalledWith(
      expect.objectContaining({
        coverUri: "file:///episode.jpg",
        coverFallbackUris: ["file:///feed.jpg"],
        signal: controller.signal,
      }),
    );
    controller.abort();
    await decision;
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("does not delete when confirmation is dismissed", async () => {
    const onConfirm = vi.fn();
    confirmMock.mockResolvedValueOnce(false);

    await confirmPodcastDownloadDeletion({
      episodeTitle: "A useful episode",
      onConfirm,
    });

    expect(onConfirm).not.toHaveBeenCalled();
  });
});
