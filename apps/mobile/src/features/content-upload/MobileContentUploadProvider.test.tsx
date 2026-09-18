import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import type {
  ContentUpload,
  ContentUploadSession,
  ContentUploadWaitOptions,
} from "@lumoralingo/api";
import type { ContentUploadQueueExecutionOptions } from "@lumoralingo/shared";
import { useAuthStore } from "@lumoralingo/store";

const uploadMocks = vi.hoisted(() => ({
  cancelSession: vi.fn(),
  getDocumentAsync: vi.fn(),
  listSessions: vi.fn(),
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
  cancelContentUploadSession: uploadMocks.cancelSession,
  createMobileContentUploadSource: (asset: { name: string; size?: number }) =>
    /\.(?:mp3|m4a|m4b|wav|zip)$/i.test(asset.name)
      ? {
          name: asset.name,
          asset,
          contentKind: "audiobook",
          inputKind: asset.name.toLowerCase().endsWith(".zip") ? "zip" : "file",
          totalSizeBytes: asset.size ?? 0,
        }
      : asset,
  getMobileContentUploadPickerOptions: () => ({
    type: ["application/epub+zip", "application/pdf"],
    copyToCacheDirectory: false,
    multiple: true,
  }),
  isSupportedContentUploadFilename: (name: string) =>
    /\.(?:epub|pdf|mobi|azw|azw3|mp3|m4a|m4b|wav|zip)$/i.test(name),
  listActiveContentUploadSessions: uploadMocks.listSessions,
  notifyContentUploadBatchCompleted: uploadMocks.notifyBatchCompleted,
  uploadMobileContentSourceAndWait: vi.fn(),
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
const audioAsset = {
  uri: "content://library/chapter.mp3",
  name: "chapter.mp3",
  mimeType: "audio/mpeg",
  size: 512,
};

function upload(status: ContentUpload["status"]): ContentUpload {
  return {
    upload_id: "upload-1",
    asset_id: "asset-1",
    content_kind: "reading",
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
  const { addAssets, chooseFiles, reselect, snapshot } =
    useMobileContentUploads();
  return (
    <View>
      <Text testID="upload-counts">
        {snapshot.activeCount}:{snapshot.readyCount}:{snapshot.failedCount}
      </Text>
      <Text testID="upload-current">
        {snapshot.items[0]
          ? `${snapshot.items[0].phase}:${snapshot.items[0].contentKind}:${snapshot.items[0].committedSizeBytes}`
          : "none"}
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
      <Pressable
        accessibilityRole="button"
        onPress={() => addAssets([audioAsset])}
      >
        <Text>Add audio</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={() => void chooseFiles()}>
        <Text>Choose</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          const id = snapshot.items[0]?.id;
          if (id) reselect(id);
        }}
      >
        <Text>Reselect</Text>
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
    uploadMocks.listSessions.mockReset();
    uploadMocks.listSessions.mockResolvedValue({ items: [] });
    uploadMocks.cancelSession.mockReset();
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
          copyToCacheDirectory: false,
          multiple: true,
        }),
      ),
    );
    await waitFor(() =>
      expect(executor).toHaveBeenCalledWith(asset, expect.any(Object)),
    );
  });

  it("classifies direct audio for resumable byte progress", async () => {
    let options: ContentUploadQueueExecutionOptions | undefined;
    const executor = vi.fn(
      (source: unknown, nextOptions: ContentUploadQueueExecutionOptions) => {
        options = nextOptions;
        expect(source).toMatchObject({
          name: "chapter.mp3",
          asset: audioAsset,
          contentKind: "audiobook",
          inputKind: "file",
          totalSizeBytes: 512,
        });
        return new Promise<ContentUpload>(() => undefined);
      },
    );
    render(
      <MobileContentUploadProvider executor={executor}>
        <Harness />
      </MobileContentUploadProvider>,
    );

    fireEvent.press(screen.getByText("Add audio"));
    await waitFor(() => expect(executor).toHaveBeenCalledOnce());
    act(() => options?.onProgress?.(256, 512));
    expect(screen.getByTestId("upload-current").props.children).toBe(
      "uploading:audiobook:256",
    );
  });

  it("restores a receiving session and asks for the same source again", async () => {
    const receiving: ContentUploadSession = {
      session_id: "session-1",
      content_kind: "audiobook",
      input_kind: "file",
      name: "chapter.mp3",
      status: "receiving",
      total_size_bytes: 512,
      received_size_bytes: 128,
      file_count: 1,
      files: [
        {
          file_id: "file-1",
          ordinal: 0,
          relative_path: "chapter.mp3",
          size_bytes: 512,
          received_size_bytes: 128,
        },
      ],
      max_chunk_bytes: 64,
      expires_at: "2026-09-18T12:00:00Z",
      upload: null,
      error: null,
      created_at: "2026-09-18T00:00:00Z",
      updated_at: "2026-09-18T00:00:01Z",
    };
    uploadMocks.listSessions.mockResolvedValue({ items: [receiving] });
    uploadMocks.getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [audioAsset],
    });
    const executor = vi.fn(
      (_source: unknown, _options: ContentUploadQueueExecutionOptions) =>
        new Promise<ContentUpload>(() => undefined),
    );
    render(
      <MobileContentUploadProvider executor={executor}>
        <Harness />
      </MobileContentUploadProvider>,
    );

    await waitFor(() =>
      expect(screen.getByTestId("upload-current").props.children).toBe(
        "reselect:audiobook:128",
      ),
    );
    fireEvent.press(screen.getByText("Reselect"));

    await waitFor(() =>
      expect(uploadMocks.getDocumentAsync).toHaveBeenCalledWith(
        expect.objectContaining({ multiple: false }),
      ),
    );
    await waitFor(() => expect(executor).toHaveBeenCalledOnce());
    expect(executor.mock.calls[0]?.[1]).toMatchObject({ session: receiving });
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
