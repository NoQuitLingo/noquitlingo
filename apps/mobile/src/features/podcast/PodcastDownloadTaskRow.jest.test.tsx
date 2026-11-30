import React from "react";
import { StyleSheet } from "react-native";
import { fireEvent, render, screen } from "@testing-library/react-native";
import { PodcastDownloadTaskRow } from "./PodcastDownloadTaskRow";
import { colorTokensByTheme } from "../../styles/tokens";

jest.mock("lucide-react-native", () => {
  const ReactRuntime = require("react");
  const { View } = require("react-native");
  const icon = (testID: string) => (props: object) =>
    ReactRuntime.createElement(View, { ...props, testID });
  return {
    AlertCircle: icon("failure-icon"),
    Headphones: icon("artwork-placeholder"),
    Pause: icon("paused-icon"),
    RefreshCw: icon("retry-icon"),
    X: icon("cancel-icon"),
  };
});
const title = "How to Notice Connected Speech in Everyday Conversations";
const props = {
  title,
  progress: 0.28,
  onRetry: jest.fn(),
  onCancel: jest.fn(),
  testID: "task",
};

beforeEach(() => {
  props.onRetry.mockClear();
  props.onCancel.mockClear();
});

describe("PodcastDownloadTaskRow selected design", () => {
  it("combines D09's compact artwork row and D08's unfilled retry icon", () => {
    render(<PodcastDownloadTaskRow {...props} status="error" />);
    expect(
      StyleSheet.flatten(screen.getByTestId("task").props.style),
    ).toMatchObject({
      minHeight: 56,
      paddingVertical: 4,
      gap: 8,
      flexDirection: "row",
    });
    expect(
      StyleSheet.flatten(
        screen.getByTestId("podcast-artwork-fallback").props.style,
      ),
    ).toMatchObject({ width: 32, height: 32, borderRadius: 6 });
    expect(screen.getByText(title).props.numberOfLines).toBe(1);
    const retry = screen.getByRole("button", {
      name: `Retry download for ${title}`,
    });
    const cancel = screen.getByRole("button", {
      name: `Cancel download for ${title}`,
    });
    for (const button of [retry, cancel]) {
      const style = StyleSheet.flatten(button.props.style);
      expect(style).toMatchObject({ width: 44, minHeight: 44 });
      expect(style).not.toHaveProperty("backgroundColor");
      expect(style).not.toHaveProperty("borderRadius");
    }
    expect(screen.getByTestId("retry-icon").props).toMatchObject({
      size: 16,
      color: colorTokensByTheme.light.text.primary,
    });
    fireEvent.press(retry);
    fireEvent.press(cancel);
    expect(props.onRetry).toHaveBeenCalledTimes(1);
    expect(props.onCancel).toHaveBeenCalledTimes(1);
  });

  it("explains an insecure connection and removes the ineffective retry action", () => {
    render(
      <PodcastDownloadTaskRow
        {...props}
        status="error"
        errorCode="insecure_audio_source"
      />,
    );
    expect(screen.getByText("Audio connection is not secure")).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: `Retry download for ${title}` }),
    ).toBeNull();
    expect(
      screen.getByRole("button", { name: `Cancel download for ${title}` }),
    ).toBeTruthy();
  });

  it("shows safe failure status without a stale progress bar or percentage", () => {
    render(<PodcastDownloadTaskRow {...props} status="error" />);
    expect(screen.getByText("Download failed")).toBeTruthy();
    expect(screen.queryByText(/28%/)).toBeNull();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(
      screen.queryByTestId("download-transfer-progress", {
        includeHiddenElements: true,
      }),
    ).toBeNull();
  });

  it("passes artwork candidates through the existing fallback renderer", () => {
    render(
      <PodcastDownloadTaskRow
        {...props}
        status="error"
        artworkUris={[
          "https://media.test/thumb.webp",
          "https://media.test/cover.webp",
        ]}
      />,
    );
    expect(screen.getByTestId("podcast-artwork-image").props.source).toEqual({
      uri: "https://media.test/thumb.webp",
    });
    fireEvent(screen.getByTestId("podcast-artwork-image"), "error");
    expect(screen.getByTestId("podcast-artwork-image").props.source).toEqual({
      uri: "https://media.test/cover.webp",
    });
    fireEvent(screen.getByTestId("podcast-artwork-image"), "error");
    expect(screen.getByTestId("artwork-placeholder")).toBeTruthy();
  });

  it("distinguishes downloading, paused and queued states without adding a button footer", () => {
    const view = render(
      <PodcastDownloadTaskRow
        {...props}
        status="downloading"
        progress={0.64}
      />,
    );
    expect(
      screen.getByRole("progressbar").props.accessibilityValue,
    ).toMatchObject({ now: 64, text: "Downloading 64%" });
    expect(
      screen.getByTestId("download-transfer-progress", {
        includeHiddenElements: true,
      }),
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: `Retry download for ${title}` }),
    ).toBeNull();
    view.rerender(
      <PodcastDownloadTaskRow {...props} status="paused" progress={0.42} />,
    );
    expect(
      screen.getByRole("progressbar").props.accessibilityValue,
    ).toMatchObject({ now: 42, text: "Download paused · 42%" });
    expect(
      screen.getByRole("button", { name: `Retry download for ${title}` }),
    ).toBeTruthy();
    view.rerender(<PodcastDownloadTaskRow {...props} status="pending" />);
    expect(screen.getByText("Waiting to download")).toBeTruthy();
    expect(screen.queryByRole("progressbar")).toBeNull();
    expect(screen.queryByText(/28%/)).toBeNull();
    expect(screen.queryByTestId("failure-icon")).toBeNull();
    expect(screen.getAllByRole("button")).toHaveLength(1);
  });

  it.each([
    [Number.NaN, 0],
    [Number.POSITIVE_INFINITY, 0],
    [-0.1, 0],
    [1.2, 100],
  ])("bounds progress %s as %s", (progress, expected) => {
    render(
      <PodcastDownloadTaskRow
        {...props}
        status="downloading"
        progress={progress}
      />,
    );
    expect(screen.getByRole("progressbar").props.accessibilityValue.now).toBe(
      expected,
    );
    expect(screen.queryByText(/NaN|Infinity/)).toBeNull();
  });
});
// Keep candidate selection independent of the scoped cover storage owner.
jest.mock("../../components/CachedCoverImage", () => ({
  CachedCoverImage: require("expo-image").Image,
}));
