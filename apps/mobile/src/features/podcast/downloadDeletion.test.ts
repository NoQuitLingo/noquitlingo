import { describe, expect, it, vi } from "vitest";

const { alertMock } = vi.hoisted(() => ({
  alertMock: vi.fn(),
}));

vi.mock("react-native", () => ({
  Alert: {
    alert: alertMock,
  },
}));

import { Alert } from "react-native";
import { confirmPodcastDownloadDeletion } from "./downloadDeletion";

describe("confirmPodcastDownloadDeletion", () => {
  it("asks for destructive confirmation before deleting a download", () => {
    const onConfirm = vi.fn();

    confirmPodcastDownloadDeletion({
      episodeTitle: "A useful episode",
      onConfirm,
    });

    expect(Alert.alert).toHaveBeenCalledWith(
      "Delete download?",
      expect.stringContaining("A useful episode"),
      expect.arrayContaining([
        expect.objectContaining({ text: "Cancel", style: "cancel" }),
        expect.objectContaining({ text: "Delete", style: "destructive" }),
      ]),
    );
    expect(onConfirm).not.toHaveBeenCalled();

    const buttons = alertMock.mock.calls[0]?.[2] as Array<{
      text: string;
      onPress?: () => void;
    }>;
    buttons.find((button) => button.text === "Delete")?.onPress?.();

    expect(onConfirm).toHaveBeenCalledTimes(1);
  });
});
