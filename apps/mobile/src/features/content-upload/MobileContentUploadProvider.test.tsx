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

const uploadMocks = vi.hoisted(() => ({
  getDocumentAsync: vi.fn(),
  notifyBatchCompleted: vi.fn(),
}));

vi.mock("react-native", async () => {
  const ReactModule = await import("react");
  const { createReactNativeMock } =
    await import("../../test/reactNativeTestingMocks");
  return createReactNativeMock(ReactModule);
});

vi.mock("expo-document-picker", () => ({
  getDocumentAsync: uploadMocks.getDocumentAsync,
}));

vi.mock("../../lib/contentUploads", () => ({
  getMobileContentUploadPickerOptions: () => ({
    type: ["application/epub+zip", "application/pdf"],
    copyToCacheDirectory: true,
    multiple: true,
  }),
  isSupportedContentUploadFilename: (name: string) =>
    /\.(?:epub|pdf|mobi|azw|azw3)$/i.test(name),
  notifyContentUploadBatchCompleted: uploadMocks.notifyBatchCompleted,
  uploadMobileLearningContentAndWait: vi.fn(),
}));

import { Pressable, Text, View } from "react-native";
import {
  MobileContentUploadProvider,
  useMobileContentUploadActions,
  useMobileContentUploads,
} from "./MobileContentUploadProvider";

const asset = {
  uri: "file:///cache/book.epub",
  name: "book.epub",
  mimeType: "application/epub+zip",
  size: 128,
};
const secondAsset = {
  uri: "file:///cache/notes.pdf",
  name: "notes.pdf",
  mimeType: "application/pdf",
  size: 256,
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

function ActionsOnlyHarness({ onRender }: { onRender: () => void }) {
  onRender();
  const { addAssets } = useMobileContentUploadActions();
  return (
    <Pressable accessibilityRole="button" onPress={() => addAssets([asset])}>
      <Text>Add without status</Text>
    </Pressable>
  );
}

function Harness() {
  const { addAssets, chooseFiles, snapshot } = useMobileContentUploads();
  return (
    <View>
      <Text testID="upload-counts">
        {snapshot.activeCount}:{snapshot.readyCount}:{snapshot.failedCount}
      </Text>
      <Pressable accessibilityRole="button" onPress={() => addAssets([asset])}>
        <Text>Add</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => addAssets([asset, secondAsset])}
      >
        <Text>Add two</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={() => void chooseFiles()}>
        <Text>Choose</Text>
      </Pressable>
    </View>
  );
}

describe("MobileContentUploadProvider", () => {
  beforeEach(() => {
    uploadMocks.getDocumentAsync.mockReset();
    uploadMocks.getDocumentAsync.mockResolvedValue({
      canceled: true,
      assets: [],
    });
    uploadMocks.notifyBatchCompleted.mockReset();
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
    expect(uploadMocks.notifyBatchCompleted).toHaveBeenCalledExactlyOnceWith(
      "scope-a",
    );
  });

  it("does not rerender action-only consumers for queue polling updates", async () => {
    let resolve!: (value: ContentUpload) => void;
    const executor = vi.fn(
      () =>
        new Promise<ContentUpload>((accept) => {
          resolve = accept;
        }),
    );
    const onRender = vi.fn();
    render(
      <MobileContentUploadProvider executor={executor}>
        <ActionsOnlyHarness onRender={onRender} />
      </MobileContentUploadProvider>,
    );

    fireEvent.press(screen.getByText("Add without status"));
    await waitFor(() => expect(executor).toHaveBeenCalledOnce());
    expect(onRender).toHaveBeenCalledOnce();

    await act(async () => resolve(upload("ready")));
    await waitFor(() =>
      expect(uploadMocks.notifyBatchCompleted).toHaveBeenCalledOnce(),
    );
    expect(onRender).toHaveBeenCalledOnce();
  });

  it("suppresses per-file mutations and announces one completed batch", async () => {
    const pending: Array<(value: ContentUpload) => void> = [];
    const executor = vi.fn(
      (_source: typeof asset, options: ContentUploadWaitOptions) =>
        new Promise<ContentUpload>((resolve) => {
          pending.push(resolve);
          expect(options.mutationNotification).toBe("none");
        }),
    );
    render(
      <MobileContentUploadProvider executor={executor}>
        <Harness />
      </MobileContentUploadProvider>,
    );

    fireEvent.press(screen.getByText("Add two"));
    expect(executor).toHaveBeenCalledTimes(1);

    await act(async () => pending[0]!(upload("ready")));
    await waitFor(() => expect(executor).toHaveBeenCalledTimes(2));
    expect(uploadMocks.notifyBatchCompleted).not.toHaveBeenCalled();

    await act(async () => pending[1]!(upload("ready")));
    await waitFor(() =>
      expect(uploadMocks.notifyBatchCompleted).toHaveBeenCalledExactlyOnceWith(
        "scope-a",
      ),
    );
  });

  it("opens the native multi-file picker and queues supported assets", async () => {
    uploadMocks.getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [asset, secondAsset],
    });
    const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
    render(
      <MobileContentUploadProvider executor={executor}>
        <Harness />
      </MobileContentUploadProvider>,
    );

    fireEvent.press(screen.getByText("Choose"));

    await waitFor(() =>
      expect(uploadMocks.getDocumentAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          copyToCacheDirectory: true,
          multiple: true,
        }),
      ),
    );
    await waitFor(() =>
      expect(executor).toHaveBeenCalledWith(asset, expect.any(Object)),
    );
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
