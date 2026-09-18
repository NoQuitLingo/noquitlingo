import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import type { ContentUpload, ContentUploadWaitOptions } from "@lumoralingo/api";
import { useAuthStore } from "@lumoralingo/store";

vi.mock("react-native", async () => {
  const ReactModule = await import("react");
  const { createReactNativeMock } =
    await import("../../test/reactNativeTestingMocks");
  return createReactNativeMock(ReactModule);
});

vi.mock("../../lib/contentUploads", () => ({
  isSupportedContentUploadFilename: (name: string) =>
    /\.(?:epub|pdf|mobi|azw|azw3)$/i.test(name),
  uploadMobileLearningContentAndWait: vi.fn(),
}));

import { Pressable, Text, View } from "react-native";
import {
  MobileContentUploadProvider,
  useMobileContentUploads,
} from "./MobileContentUploadProvider";

const asset = {
  uri: "file:///cache/book.epub",
  name: "book.epub",
  mimeType: "application/epub+zip",
  size: 128,
};

function upload(status: ContentUpload["status"]): ContentUpload {
  return {
    upload_id: "upload-1",
    asset_id: "asset-1",
    status,
    reused: false,
    format: "epub",
    size_bytes: 128,
    title: null,
    item_id: null,
    source_item_id: null,
    original_filename: "book.epub",
    error: null,
    created_at: "2026-09-17T00:00:00Z",
    updated_at: "2026-09-17T00:00:00Z",
  };
}

function Harness() {
  const { addAssets, snapshot } = useMobileContentUploads();
  return (
    <View>
      <Text testID="upload-counts">
        {snapshot.activeCount}:{snapshot.readyCount}:{snapshot.failedCount}
      </Text>
      <Pressable accessibilityRole="button" onPress={() => addAssets([asset])}>
        <Text>Add</Text>
      </Pressable>
    </View>
  );
}

describe("MobileContentUploadProvider", () => {
  beforeEach(() => {
    useAuthStore.setState({ sessionScope: "scope-a" });
  });

  it("publishes queue progress to navigation consumers", async () => {
    let resolve!: (value: ContentUpload) => void;
    const executor = vi.fn(
      (_source: typeof asset, _options: ContentUploadWaitOptions) =>
        new Promise<ContentUpload>((accept) => {
          resolve = accept;
        }),
    );
    render(
      <MobileContentUploadProvider executor={executor}>
        <Harness />
      </MobileContentUploadProvider>,
    );

    fireEvent.press(screen.getByText("Add"));
    expect(screen.getByText("1:0:0")).toBeTruthy();
    expect(executor).toHaveBeenCalledWith(asset, expect.any(Object));

    await act(async () => resolve(upload("ready")));
    await waitFor(() => expect(screen.getByText("0:1:0")).toBeTruthy());
  });

  it("aborts and clears uploads when the account scope changes", async () => {
    let signal: AbortSignal | undefined;
    const executor = vi.fn(
      (_source: typeof asset, options: ContentUploadWaitOptions) => {
        signal = options.signal;
        return new Promise<ContentUpload>(() => undefined);
      },
    );
    render(
      <MobileContentUploadProvider executor={executor}>
        <Harness />
      </MobileContentUploadProvider>,
    );
    fireEvent.press(screen.getByText("Add"));

    act(() => useAuthStore.setState({ sessionScope: "scope-b" }));

    await waitFor(() => expect(screen.getByText("0:0:0")).toBeTruthy());
    expect(signal?.aborted).toBe(true);
  });
});
