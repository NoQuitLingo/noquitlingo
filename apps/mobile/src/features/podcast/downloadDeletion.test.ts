import { describe, expect, it, vi } from "vitest";

const { confirmMock } = vi.hoisted(() => ({
  confirmMock: vi.fn(),
}));

vi.mock("../../components/ui/nativeDialog", () => ({
  confirmNativeDialog: confirmMock,
}));

import { confirmPodcastDownloadDeletion } from "./downloadDeletion";

describe("confirmPodcastDownloadDeletion", () => {
  it("asks for destructive confirmation before deleting a download", async () => {
    const onConfirm = vi.fn();
    confirmMock.mockResolvedValueOnce(true);

    await confirmPodcastDownloadDeletion({
      episodeTitle: "A useful episode",
      onConfirm,
    });

    expect(confirmMock).toHaveBeenCalledWith({
      title: "Delete download?",
      message: expect.stringContaining("A useful episode"),
      confirmLabel: "Delete",
      role: "destructive",
    });

    expect(onConfirm).toHaveBeenCalledTimes(1);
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
