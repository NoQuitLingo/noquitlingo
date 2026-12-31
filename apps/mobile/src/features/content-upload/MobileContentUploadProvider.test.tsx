import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react-native/pure";
import {
  authService,
  type ContentUpload,
  type ContentUploadKind,
  type ContentUploadSession,
  type ContentUploadWaitOptions,
} from "@noquitlingo/api";
import type {
  ContentUploadQueueExecutionOptions,
  ContentUploadQueueExecutor,
  ContentUploadQueueSnapshot,
} from "@noquitlingo/shared";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@noquitlingo/shared/client-cache";
import type { DocumentPickerResult } from "expo-document-picker";
import type { MobileContentUploadSource } from "../../lib/contentUploads";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "../../components/ui/nativeNotice";
import * as actionFailure from "../../utils/mobileActionFailure";
import * as safeArea from "react-native-safe-area-context";
import { setupUser } from "../../test/renderWithProviders";
import { useAuthStore } from "@noquitlingo/store";

const uploadMocks = vi.hoisted(() => ({
  cancelSession: vi.fn(),
  getDocumentAsync: vi.fn(),
  listSessions: vi.fn(),
  notifyBatchCompleted: vi.fn(),
  markUploadShelvesForRefresh: vi.fn(),
  haptic: vi.fn(),
  comicsEnabled: true,
}));

vi.mock("react-native", async () => {
  const ReactModule = await import("react");
  const { createReactNativeMock } =
    await import("../../test/reactNativeTestingMocks");
  const native = createReactNativeMock(ReactModule);
  return {
    ...native,
    // Retain native Pressable accessibility/disabled semantics in this adapter test.
    Pressable: (props: Record<string, unknown>) =>
      ReactModule.createElement(native.Pressable, {
        ...props,
        accessible: props.accessible ?? true,
        pointerEvents: props.disabled ? "none" : props.pointerEvents,
        onPress: props.disabled ? undefined : props.onPress,
      }),
  };
});

vi.mock("../../lib/mobileHaptics", () => ({
  playMobileHaptic: uploadMocks.haptic,
}));

let cache: ClientReadCache;
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => cache,
}));

vi.mock("../../lib/mobileReadingCatalog", () => ({
  markMobileUploadShelvesForRefresh: uploadMocks.markUploadShelvesForRefresh,
}));

vi.mock("../../hooks/useFeatureEnabled", () => ({
  useFeatureEnabled: () => uploadMocks.comicsEnabled,
}));

vi.mock("expo-document-picker", () => ({
  getDocumentAsync: uploadMocks.getDocumentAsync,
}));

vi.mock("../../lib/contentUploads", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../lib/contentUploads")>()),
  cancelContentUploadSession: uploadMocks.cancelSession,
  listActiveContentUploadSessions: uploadMocks.listSessions,
  notifyContentUploadBatchCompleted: uploadMocks.notifyBatchCompleted,
  uploadMobileContentSourceAndWait: vi.fn(),
}));

import { Pressable, Text, View } from "react-native";
import {
  MobileContentUploadProvider,
  useMobileContentUploadActions,
  useMobileContentUploadSnapshot,
} from "./MobileContentUploadProvider";

const asset = {
  uri: "file:///cache/book.epub",
  name: "book.epub",
  lastModified: 0,
  mimeType: "application/epub+zip",
  size: 128,
};
const brokenAsset = {
  ...asset,
  uri: "file:///cache/broken.epub",
  name: "broken.epub",
};
const secondAsset = {
  uri: "file:///cache/notes.pdf",
  name: "notes.pdf",
  lastModified: 0,
  mimeType: "application/pdf",
  size: 256,
};
const audioAsset = {
  uri: "content://library/chapter.mp3",
  name: "chapter.mp3",
  lastModified: 0,
  mimeType: "audio/mpeg",
  size: 512,
};
const zipAsset = {
  uri: "content://library/comic.zip",
  name: "comic.zip",
  lastModified: 0,
  mimeType: "application/zip",
  size: 1024,
};

type UploadActions = ReturnType<typeof useMobileContentUploadActions>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  return { promise, resolve, reject };
}

function receivingSession(
  source = zipAsset,
  kind: ContentUploadKind = "comic",
): ContentUploadSession {
  return {
    session_id: "session-1",
    content_kind: kind,
    input_kind: "file",
    name: source.name,
    status: "receiving",
    total_size_bytes: source.size,
    received_size_bytes: 64,
    file_count: 1,
    files: [
      {
        file_id: "file-1",
        ordinal: 0,
        relative_path: source.name,
        size_bytes: source.size,
        received_size_bytes: 64,
      },
    ],
    max_chunk_bytes: 64,
    expires_at: "2026-09-18T12:00:00Z",
    upload: null,
    error: null,
    created_at: "2026-09-18T00:00:00Z",
    updated_at: "2026-09-18T00:00:01Z",
  };
}

function sessionExecutor(session: ContentUploadSession) {
  return vi.fn<ContentUploadQueueExecutor<MobileContentUploadSource>>(
    (_source, options) => {
      options.onSession?.(session);
      return new Promise<ContentUpload>((_resolve, reject) => {
        options.signal?.addEventListener(
          "abort",
          () =>
            reject(Object.assign(new Error("Aborted"), { name: "AbortError" })),
          { once: true },
        );
      });
    },
  );
}

const token = `header.${btoa(JSON.stringify({ sub: "1" }))}.signature`;

function setScope(scope: string | null) {
  authService.setSessionScope(scope);
  useAuthStore.setState({ sessionScope: scope });
  cache.setScope(scope);
}

function renderProvider(
  executor: ContentUploadQueueExecutor<MobileContentUploadSource>,
  harnessProps?: React.ComponentProps<typeof Harness>,
) {
  return render(
    <MobileContentUploadProvider executor={executor}>
      <Harness {...harnessProps} />
    </MobileContentUploadProvider>,
  );
}

function chooseDestination(filename: string, destination: string) {
  return within(screen.getByLabelText(filename)).getByRole("radio", {
    name: destination,
  });
}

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

const formatMismatchUpload: ContentUpload = {
  ...upload("failed"),
  original_filename: brokenAsset.name,
  error: { code: "content_upload.format_mismatch", retryable: false },
};

function ActionsOnlyHarness({ onRender }: { onRender: () => void }) {
  onRender();
  const { addAssets } = useMobileContentUploadActions();
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => addAssets([asset], "reading")}
    >
      <Text>Add without status</Text>
    </Pressable>
  );
}

function Harness({
  onActions,
  onSnapshot,
}: {
  onActions?: (actions: UploadActions) => void;
  onSnapshot?: (snapshot: ContentUploadQueueSnapshot) => void;
}) {
  const actions = useMobileContentUploadActions();
  const {
    addAssets,
    chooseFiles,
    reselect,
    pause,
    resume,
    cancel,
    cancelReadingBatch,
  } = actions;
  const snapshot = useMobileContentUploadSnapshot();
  React.useEffect(() => onActions?.(actions), [actions, onActions]);
  React.useEffect(() => onSnapshot?.(snapshot), [onSnapshot, snapshot]);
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
      <Pressable
        accessibilityRole="button"
        onPress={() => addAssets([asset], "reading")}
      >
        <Text>Add book</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => addAssets([asset, secondAsset], "reading")}
      >
        <Text>Add two</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => addAssets([zipAsset], "comic")}
      >
        <Text>Add Comic ZIP</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => addAssets([asset], "comic")}
      >
        <Text>Add Comic EPUB</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => addAssets([audioAsset])}
      >
        <Text>Add audio</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => void chooseFiles("reading")}
      >
        <Text>Choose books</Text>
      </Pressable>
      <Pressable accessibilityRole="button" onPress={() => void chooseFiles()}>
        <Text>Choose</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => void chooseFiles("comic")}
      >
        <Text>Choose comics</Text>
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
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          const id = snapshot.items[0]?.id;
          if (id) pause(id);
        }}
      >
        <Text>Pause upload</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          const id = snapshot.items[0]?.id;
          if (id) resume(id);
        }}
      >
        <Text>Resume upload</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          const id = snapshot.items[0]?.id;
          if (id) void cancel(id);
        }}
      >
        <Text>Cancel upload</Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        onPress={() => {
          const id = snapshot.items.find((item) => item.phase !== "ready")?.id;
          if (id) cancelReadingBatch(id);
        }}
      >
        <Text>Cancel book batch</Text>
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
    uploadMocks.markUploadShelvesForRefresh.mockReset();
    uploadMocks.comicsEnabled = true;
    uploadMocks.haptic.mockReset();
    authService.invalidateRuntime();
    cache = new ClientReadCache(createMemoryCacheStorage());
    setScope("scope-a");
    resetNativeNoticesForTests();
  });

  afterEach(() => vi.restoreAllMocks());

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

    fireEvent.press(screen.getByText("Add book"));
    expect(screen.getByText("1:0:0")).toBeTruthy();
    expect(executor).toHaveBeenCalledWith(asset, expect.any(Object));

    await act(async () => resolve(upload("ready")));
    await waitFor(() => expect(screen.getByText("0:1:0")).toBeTruthy());
    expect(uploadMocks.notifyBatchCompleted).toHaveBeenCalledExactlyOnceWith(
      "scope-a",
    );
  });

  it("opens the book picker after provider sign-in installs credentials for the bound account", async () => {
    const executor = vi.fn(async () => upload("ready"));
    uploadMocks.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [asset],
    });
    renderProvider(executor);

    // The mobile shell can mount after binding the scope but before provider
    // credentials are installed. That handoff does not change the scope again.
    try {
      await act(() =>
        authService.loginWithProvider({
          origin: authService.getBaseUrl(),
          access_token: token,
          refresh_token: token,
          token_type: "bearer",
          expires_in: 3600,
          user_id: 1,
          email: "new@example.test",
          account_created: true,
        }),
      );
      await setupUser().press(
        screen.getByRole("button", { name: "Choose books" }),
      );
      expect(uploadMocks.getDocumentAsync).toHaveBeenCalledOnce();
      expect(executor).toHaveBeenCalledExactlyOnceWith(
        asset,
        expect.any(Object),
      );
    } finally {
      await act(() => authService.clearTokens());
    }
  });

  it("opens and queues a book after mandatory email verification without changing accounts", async () => {
    const user = setupUser();
    const executor = vi.fn(async () => upload("ready"));
    const profile = {
      id: 1,
      email: "new@example.test",
      username: null,
      avatar_url: null,
      role: "user",
      is_active: true,
      email_verification_required: true,
      created_at: "2026-01-01T00:00:00Z",
    };
    vi.spyOn(authService, "fetchBackend")
      .mockResolvedValueOnce(Response.json({ ...profile, is_verified: false }))
      .mockResolvedValueOnce(Response.json({ ...profile, is_verified: true }));
    uploadMocks.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [asset],
    });
    // The shell is already mounted with a bound account, but platform-init
    // withholds learning access until the profile refresh after confirmation.
    cache.setScope(null);
    renderProvider(executor);
    try {
      await authService.setAccessToken(token, 3600);
      await authService.getCurrentUserWithAdmission();
      await user.press(screen.getByRole("button", { name: "Choose books" }));
      expect(uploadMocks.getDocumentAsync).not.toHaveBeenCalled();
      expect(uploadMocks.listSessions).not.toHaveBeenCalled();

      const verified = await authService.getCurrentUserWithAdmission();
      expect(verified.user?.is_verified).toBe(true);
      act(() => cache.setScope(verified.scope));
      await user.press(screen.getByRole("button", { name: "Choose books" }));
      expect(uploadMocks.getDocumentAsync).toHaveBeenCalledOnce();
      expect(executor).toHaveBeenCalledExactlyOnceWith(
        asset,
        expect.any(Object),
      );
    } finally {
      await act(() => authService.clearTokens());
    }
  });

  it("retires a draft and accepts new files when the same account is readmitted in one render", async () => {
    const user = setupUser();
    const executor = vi.fn(async () => upload("ready"));
    uploadMocks.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [asset],
    });
    const observed = vi.fn<(actions: UploadActions) => void>();
    renderProvider(executor, { onActions: observed });
    const previous = observed.mock.calls.at(-1)![0];
    await user.press(screen.getByRole("button", { name: "Choose" }));
    expect(screen.getByText("Choose a category")).toBeTruthy();

    act(() => {
      cache.setScope(null);
      cache.setScope("scope-a");
      // The previous actions must already be obsolete before React commits.
      expect(previous.addAssets([secondAsset], "reading")).toEqual({
        accepted: 0,
        rejected: 1,
      });
    });
    expect(screen.queryByText("Choose a category")).toBeNull();
    await user.press(screen.getByRole("button", { name: "Add book" }));
    expect(executor).toHaveBeenCalledExactlyOnceWith(asset, expect.any(Object));
  });

  it("clears the completed batch automatically after showing the successful outcome", async () => {
    vi.useFakeTimers();
    try {
      render(
        <MobileContentUploadProvider executor={async () => upload("ready")}>
          <Harness />
        </MobileContentUploadProvider>,
      );
      await act(async () => fireEvent.press(screen.getByText("Add book")));
      expect(screen.getByText("0:1:0")).toBeTruthy();
      await act(() => vi.advanceTimersByTimeAsync(3000));
      expect(screen.getByText("0:0:0")).toBeTruthy();
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not rerender action-only consumers for queue polling updates", async () => {
    let resolve!: (value: ContentUpload) => void;
    let options!: ContentUploadQueueExecutionOptions;
    const executor = vi.fn(
      (
        _source: MobileContentUploadSource,
        next: ContentUploadQueueExecutionOptions,
      ) =>
        new Promise<ContentUpload>((accept) => {
          options = next;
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
    act(() => options.onProgress?.(64, 128));
    act(() => options.onUpdate?.(upload("validating")));
    act(() => options.onUpdate?.(upload("indexing")));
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
    expect(uploadMocks.markUploadShelvesForRefresh).not.toHaveBeenCalled();
    expect(uploadMocks.haptic).not.toHaveBeenCalled();

    await act(async () =>
      pending[1]!({ ...upload("ready"), content_kind: "audiobook" }),
    );
    await waitFor(() =>
      expect(uploadMocks.notifyBatchCompleted).toHaveBeenCalledExactlyOnceWith(
        "scope-a",
      ),
    );
    expect(
      uploadMocks.markUploadShelvesForRefresh,
    ).toHaveBeenCalledExactlyOnceWith(
      "scope-a",
      new Set(["reading", "audiobook"]),
    );
    expect(uploadMocks.haptic).toHaveBeenCalledExactlyOnceWith(
      "complete",
      expect.any(Function),
    );
  });

  it("aborts the transferring book and skips queued books when the reading batch is canceled", async () => {
    const executor = vi
      .fn<ContentUploadQueueExecutor<MobileContentUploadSource>>()
      .mockImplementationOnce(async (_source, { signal }) => {
        return new Promise<ContentUpload>((_resolve, reject) => {
          signal?.addEventListener(
            "abort",
            () => reject(new Error("Aborted")),
            { once: true },
          );
        });
      })
      .mockResolvedValue(upload("ready"));
    renderProvider(executor);

    fireEvent.press(screen.getByText("Add two"));
    expect(screen.getByText("2:0:0")).toBeTruthy();
    fireEvent.press(screen.getByText("Cancel book batch"));
    await waitFor(() => expect(screen.getByText("0:0:0")).toBeTruthy());
    expect(executor.mock.calls[0]?.[1].signal?.aborted).toBe(true);
    expect(executor).toHaveBeenCalledTimes(1);
    expect(uploadMocks.notifyBatchCompleted).not.toHaveBeenCalled();
    expect(uploadMocks.haptic).not.toHaveBeenCalled();

    fireEvent.press(screen.getByText("Add book"));
    await waitFor(() => expect(screen.getByText("0:1:0")).toBeTruthy());
    expect(executor).toHaveBeenCalledTimes(2);
  });

  it("preserves a reading upload the server has accepted even if an earlier Cancel press arrives", async () => {
    let finish!: (value: ContentUpload) => void;
    const executor = vi
      .fn<ContentUploadQueueExecutor<MobileContentUploadSource>>()
      .mockImplementation((_source, { onUpdate }) => {
        onUpdate?.(upload("validating"));
        return new Promise<ContentUpload>((resolve) => {
          finish = resolve;
        });
      });
    renderProvider(executor);

    fireEvent.press(screen.getByText("Add book"));
    expect(screen.getByText("validating:reading:0")).toBeTruthy();
    fireEvent.press(screen.getByText("Cancel book batch"));
    expect(executor.mock.calls[0]?.[1].signal?.aborted).toBe(false);
    await act(async () => finish(upload("ready")));
    expect(screen.getByText("0:1:0")).toBeTruthy();
  });

  it("keeps automatically restored processing silent when it completes", async () => {
    uploadMocks.listSessions.mockResolvedValue({
      items: [
        {
          ...receivingSession(),
          status: "linked",
          upload: upload("indexing"),
        },
      ],
    });
    const executor = vi
      .fn<ContentUploadQueueExecutor<MobileContentUploadSource>>()
      .mockResolvedValue(upload("ready"));
    renderProvider(executor);
    await waitFor(() =>
      expect(uploadMocks.notifyBatchCompleted).toHaveBeenCalledOnce(),
    );
    expect(uploadMocks.haptic).not.toHaveBeenCalled();
  });

  it("emits one failure outcome for a failed user-started batch", async () => {
    const executor = vi
      .fn<ContentUploadQueueExecutor<MobileContentUploadSource>>()
      .mockRejectedValue(new Error("upload unavailable"));
    renderProvider(executor);
    fireEvent.press(screen.getByText("Add two"));
    await waitFor(() => expect(screen.getByText("0:0:2")).toBeTruthy());
    expect(uploadMocks.haptic).toHaveBeenCalledExactlyOnceWith(
      "error",
      expect.any(Function),
    );
  });

  it("warns about a server format mismatch without publishing persistent upload status", async () => {
    const run = deferred<ContentUpload>();
    const onSnapshot = vi.fn();
    uploadMocks.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [brokenAsset],
    });
    renderProvider(() => run.promise, { onSnapshot });

    await setupUser().press(
      screen.getByRole("button", { name: "Choose books" }),
    );
    expect(screen.getByText("1:0:0")).toBeTruthy();
    await act(async () => run.resolve(formatMismatchUpload));

    const notice = getActiveNativeNotice();
    expect(notice).toMatchObject({
      title: { id: "sources:uploads.errors.unsupportedFormat" },
      message: "broken.epub",
      tone: "warning",
      placement: "bottom",
      singleLine: true,
    });
    expect(notice?.action).toBeUndefined();
    expect(onSnapshot).toHaveBeenLastCalledWith(
      expect.objectContaining({
        items: [],
        totalCount: 0,
        finishedCount: 0,
        failedCount: 0,
      }),
    );
  });

  it("keeps a retryable format failure visible beside a notice-only rejection", async () => {
    const onSnapshot = vi.fn();
    const executor = vi
      .fn<ContentUploadQueueExecutor<MobileContentUploadSource>>()
      .mockResolvedValueOnce(formatMismatchUpload)
      .mockResolvedValueOnce({
        ...upload("failed"),
        upload_id: "upload-2",
        asset_id: "asset-2",
        error: { code: "content_upload.format_mismatch", retryable: true },
      });
    uploadMocks.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [brokenAsset, asset],
    });
    renderProvider(executor, { onSnapshot });

    await setupUser().press(
      screen.getByRole("button", { name: "Choose books" }),
    );
    await waitFor(() =>
      expect(onSnapshot).toHaveBeenLastCalledWith(
        expect.objectContaining({
          items: [
            expect.objectContaining({
              name: "book.epub",
              phase: "failed",
              retryable: true,
            }),
          ],
          totalCount: 1,
          finishedCount: 1,
          failedCount: 1,
        }),
      ),
    );
    expect(getActiveNativeNotice()?.message).toEqual({
      id: "sources:uploads.errors.unsupportedFormat",
    });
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

    fireEvent.press(screen.getByText("Choose books"));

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
    fireEvent.press(screen.getByText("Add book"));

    act(() => useAuthStore.setState({ sessionScope: "scope-b" }));

    await waitFor(() => expect(screen.getByText("0:0:0")).toBeTruthy());
    expect(signal?.aborted).toBe(true);
  });

  it("does not mount the destination sheet or read safe-area insets while idle", () => {
    const insets = vi.spyOn(safeArea, "useSafeAreaInsets");
    renderProvider(vi.fn(() => new Promise<ContentUpload>(() => undefined)));

    expect(
      screen.queryByRole("header", { name: "Choose a category" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: "Add" })).toBeNull();
    expect(insets).not.toHaveBeenCalled();
  });

  it.each([
    ["ZIP", zipAsset],
    ["EPUB", asset],
  ] as const)(
    "queues explicit Comic %s assets without an ambiguous choice",
    async (format, source) => {
      const user = setupUser();
      const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
      renderProvider(executor);

      await user.press(
        screen.getByRole("button", { name: `Add Comic ${format}` }),
      );

      expect(executor).toHaveBeenCalledExactlyOnceWith(
        {
          name: source.name,
          asset: source,
          contentKind: "comic",
          inputKind: "file",
          totalSizeBytes: source.size,
        },
        expect.any(Object),
      );
      expect(screen.getByTestId("upload-current").props.children).toBe(
        "uploading:comic:0",
      );
      expect(screen.queryByText("Choose a category")).toBeNull();
    },
  );

  it.each([zipAsset, asset])(
    "keeps explicit Comic intent through the native picker for $name",
    async (source) => {
      const user = setupUser();
      uploadMocks.getDocumentAsync.mockResolvedValue({
        canceled: false,
        assets: [source],
      });
      const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
      renderProvider(executor);

      await user.press(screen.getByRole("button", { name: "Choose comics" }));

      expect(executor).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          asset: source,
          contentKind: "comic",
          inputKind: "file",
        }),
        expect.any(Object),
      );
      expect(uploadMocks.getDocumentAsync).toHaveBeenCalledWith(
        expect.objectContaining({
          multiple: true,
          copyToCacheDirectory: false,
        }),
      );
      expect(screen.queryByText("Choose a category")).toBeNull();
    },
  );

  it("uploads none of a mixed generic selection until every destination is chosen and confirmed", async () => {
    const user = setupUser();
    uploadMocks.getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [asset, zipAsset, secondAsset],
    });
    const runs = [
      deferred<ContentUpload>(),
      deferred<ContentUpload>(),
      deferred<ContentUpload>(),
    ];
    const executor = vi
      .fn<ContentUploadQueueExecutor<MobileContentUploadSource>>()
      .mockImplementationOnce(() => runs[0]!.promise)
      .mockImplementationOnce(() => runs[1]!.promise)
      .mockImplementationOnce(() => runs[2]!.promise);
    renderProvider(executor);

    await user.press(screen.getByRole("button", { name: "Choose" }));
    expect(
      screen.getByRole("header", { name: "Choose a category" }),
    ).toBeTruthy();
    expect(
      chooseDestination(secondAsset.name, "Books").props.accessibilityState
        .checked,
    ).toBe(true);
    await user.press(
      screen.getByRole("button", { name: "Add", disabled: true }),
    );
    expect(executor).not.toHaveBeenCalled();

    await user.press(chooseDestination(asset.name, "Comics"));
    expect(
      screen.getByRole("button", { name: "Add", disabled: true }),
    ).toBeTruthy();
    expect(executor).not.toHaveBeenCalled();
    await user.press(chooseDestination(zipAsset.name, "Audiobooks"));
    expect(executor).not.toHaveBeenCalled();
    expect(screen.getByText("0:0:0")).toBeTruthy();

    await user.press(
      screen.getByRole("button", { name: "Add", disabled: false }),
    );
    expect(screen.queryByText("Choose a category")).toBeNull();
    expect(executor).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        asset,
        contentKind: "comic",
        inputKind: "file",
      }),
      expect.any(Object),
    );
    expect(screen.getByText("3:0:0")).toBeTruthy();
    await act(async () =>
      runs[0]!.resolve({ ...upload("ready"), content_kind: "comic" }),
    );
    expect(executor).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        asset: zipAsset,
        contentKind: "audiobook",
        inputKind: "zip",
      }),
      expect.any(Object),
    );
    await act(async () =>
      runs[1]!.resolve({ ...upload("ready"), content_kind: "audiobook" }),
    );
    expect(executor).toHaveBeenNthCalledWith(
      3,
      secondAsset,
      expect.any(Object),
    );
    await act(async () => runs[2]!.resolve(upload("ready")));
    expect(uploadMocks.notifyBatchCompleted).toHaveBeenCalledExactlyOnceWith(
      "scope-a",
    );
  });

  it("discards the entire unconfirmed batch on cancel and permits a fresh selection", async () => {
    const user = setupUser();
    uploadMocks.getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [asset, zipAsset, secondAsset],
    });
    const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
    renderProvider(executor);

    await user.press(screen.getByRole("button", { name: "Choose" }));
    await user.press(chooseDestination(asset.name, "Comics"));
    await user.press(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByText("Choose a category")).toBeNull();
    expect(executor).not.toHaveBeenCalled();
    expect(getActiveNativeNotice()).toBeNull();

    await user.press(screen.getByRole("button", { name: "Add book" }));
    expect(executor).toHaveBeenCalledExactlyOnceWith(asset, expect.any(Object));
    expect(screen.getByText("1:0:0")).toBeTruthy();
  });

  it("counts only incompatible picks when part of a selection can be uploaded", async () => {
    uploadMocks.comicsEnabled = false;
    uploadMocks.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [
        asset,
        { ...asset, name: "pages.cbz" },
        { ...asset, name: "notes.txt" },
      ],
    });
    const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
    renderProvider(executor);

    await setupUser().press(screen.getByRole("button", { name: "Choose" }));

    expect(executor).toHaveBeenCalledExactlyOnceWith(asset, expect.any(Object));
    expect(screen.queryByText("Choose a category")).toBeNull();
    expect(getActiveNativeNotice()?.message).toEqual({
      id: "sources:uploads.destination.unsupportedSkipped",
      values: { count: 2, formattedCount: "2" },
    });
  });

  it("uses book and audiobook guidance when a Comic file is the only pick and Comics is off", async () => {
    uploadMocks.comicsEnabled = false;
    uploadMocks.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [{ ...asset, name: "pages.cbz" }],
    });
    const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
    renderProvider(executor);

    await setupUser().press(screen.getByRole("button", { name: "Choose" }));

    expect(executor).not.toHaveBeenCalled();
    expect(getActiveNativeNotice()?.message).toEqual({
      id: "sources:uploads.destination.unsupportedWithoutComicsNotice",
    });
  });

  it("does not reselect into a restored Comic upload while Comics is off", async () => {
    uploadMocks.comicsEnabled = false;
    uploadMocks.listSessions.mockResolvedValue({ items: [receivingSession()] });
    const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
    renderProvider(executor);

    await screen.findByText("reselect:comic:64");
    await setupUser().press(screen.getByRole("button", { name: "Reselect" }));

    expect(uploadMocks.getDocumentAsync).not.toHaveBeenCalled();
    expect(executor).not.toHaveBeenCalled();
    expect(screen.getByText("reselect:comic:64")).toBeTruthy();
  });

  it("treats a canceled native picker as a no-op", async () => {
    const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
    renderProvider(executor);
    await setupUser().press(screen.getByRole("button", { name: "Choose" }));

    expect(executor).not.toHaveBeenCalled();
    expect(screen.queryByText("Choose a category")).toBeNull();
    expect(getActiveNativeNotice()).toBeNull();
  });

  it("rejects PDF-as-Comic without falling back to Reading", async () => {
    uploadMocks.getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [secondAsset],
    });
    const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
    renderProvider(executor);
    await setupUser().press(
      screen.getByRole("button", { name: "Choose comics" }),
    );

    expect(executor).not.toHaveBeenCalled();
    expect(getActiveNativeNotice()?.dedupeKey).toBe(
      "content-upload-unsupported-selection",
    );
    expect(screen.queryByText("Choose a category")).toBeNull();
  });

  it.each([zipAsset, asset])(
    "preserves the Comic destination after pause, restart and reselect of $name",
    async (source) => {
      const user = setupUser();
      const session = receivingSession(source);
      const executor = sessionExecutor(session);
      uploadMocks.getDocumentAsync.mockResolvedValue({
        canceled: false,
        assets: [source],
      });
      const view = renderProvider(executor);

      await user.press(screen.getByRole("button", { name: "Choose comics" }));
      const signal = executor.mock.calls[0]![1].signal;
      await user.press(screen.getByRole("button", { name: "Pause upload" }));
      expect(signal?.aborted).toBe(true);
      expect(screen.getByTestId("upload-current").props.children).toBe(
        "paused:comic:64",
      );
      expect(uploadMocks.notifyBatchCompleted).not.toHaveBeenCalled();

      view.unmount();
      uploadMocks.listSessions.mockResolvedValue({ items: [session] });
      renderProvider(executor);
      await waitFor(() =>
        expect(screen.getByTestId("upload-current").props.children).toBe(
          "reselect:comic:64",
        ),
      );
      expect(executor).toHaveBeenCalledTimes(1);
      await user.press(screen.getByRole("button", { name: "Reselect" }));

      expect(uploadMocks.getDocumentAsync).toHaveBeenLastCalledWith(
        expect.objectContaining({ multiple: false }),
      );
      expect(executor).toHaveBeenNthCalledWith(
        2,
        expect.objectContaining({
          asset: source,
          contentKind: "comic",
          inputKind: "file",
        }),
        expect.objectContaining({ session }),
      );
      expect(screen.queryByText("Choose a category")).toBeNull();
    },
  );

  it("resumes and cancels a Comic session without changing its destination or offset", async () => {
    const user = setupUser();
    const session = receivingSession();
    const executor = sessionExecutor(session);
    uploadMocks.cancelSession.mockResolvedValue({
      ...session,
      status: "canceled",
    });
    renderProvider(executor);

    await user.press(screen.getByRole("button", { name: "Add Comic ZIP" }));
    await user.press(screen.getByRole("button", { name: "Pause upload" }));
    await user.press(screen.getByRole("button", { name: "Resume upload" }));
    expect(executor).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        asset: zipAsset,
        contentKind: "comic",
        inputKind: "file",
      }),
      expect.objectContaining({ session }),
    );
    expect(screen.getByTestId("upload-current").props.children).toBe(
      "uploading:comic:64",
    );
    await user.press(screen.getByRole("button", { name: "Cancel upload" }));
    expect(executor.mock.calls[1]![1].signal?.aborted).toBe(true);
    expect(uploadMocks.cancelSession).toHaveBeenCalledExactlyOnceWith(
      session,
      expect.any(Object),
    );
    expect(screen.getByTestId("upload-current").props.children).toBe(
      "canceled:comic:64",
    );
    expect(uploadMocks.notifyBatchCompleted).not.toHaveBeenCalled();
  });

  it("retains a restored Comic session after cancellation or incompatible reselect", async () => {
    const user = setupUser();
    const session = receivingSession();
    uploadMocks.listSessions.mockResolvedValue({ items: [session] });
    const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
    renderProvider(executor);
    await waitFor(() =>
      expect(screen.getByTestId("upload-current").props.children).toBe(
        "reselect:comic:64",
      ),
    );

    await user.press(screen.getByRole("button", { name: "Reselect" }));
    expect(getActiveNativeNotice()).toBeNull();
    uploadMocks.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [secondAsset],
    });
    await user.press(screen.getByRole("button", { name: "Reselect" }));
    expect(getActiveNativeNotice()?.dedupeKey).toBe(
      "content-upload-unsupported-selection",
    );
    expect(executor).not.toHaveBeenCalled();
    expect(screen.getByTestId("upload-current").props.children).toBe(
      "reselect:comic:64",
    );

    uploadMocks.getDocumentAsync.mockResolvedValueOnce({
      canceled: false,
      assets: [zipAsset],
    });
    await user.press(screen.getByRole("button", { name: "Reselect" }));
    expect(executor).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        asset: zipAsset,
        contentKind: "comic",
        inputKind: "file",
      }),
      expect.objectContaining({ session }),
    );
  });

  it("retires unconfirmed choices and old actions through A -> B -> A", async () => {
    const user = setupUser();
    const observed = vi.fn<(actions: UploadActions) => void>();
    const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
    uploadMocks.getDocumentAsync.mockResolvedValue({
      canceled: false,
      assets: [asset, zipAsset],
    });
    renderProvider(executor, { onActions: observed });
    const retired = observed.mock.calls.at(-1)![0];
    await user.press(screen.getByRole("button", { name: "Choose" }));
    await user.press(chooseDestination(asset.name, "Comics"));

    act(() => setScope("scope-b"));
    expect(screen.queryByText("Choose a category")).toBeNull();
    act(() => setScope("scope-a"));
    expect(screen.queryByText("Choose a category")).toBeNull();
    await act(async () => {
      expect(retired.addAssets([zipAsset], "comic")).toEqual({
        accepted: 0,
        rejected: 1,
      });
      await retired.chooseFiles("comic");
    });
    expect(uploadMocks.getDocumentAsync).toHaveBeenCalledOnce();
    expect(executor).not.toHaveBeenCalled();

    await user.press(screen.getByRole("button", { name: "Add Comic ZIP" }));
    expect(executor).toHaveBeenCalledOnce();
    expect(screen.getByText("1:0:0")).toBeTruthy();
  });

  it.each(["result", "error"] as const)(
    "ignores a late native picker %s across store-only A -> B -> A",
    async (outcome) => {
      const user = setupUser();
      const picker = deferred<DocumentPickerResult>();
      const feedback = vi.spyOn(
        actionFailure,
        "getMobileActionFailureFeedback",
      );
      uploadMocks.getDocumentAsync.mockReturnValueOnce(picker.promise);
      const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
      renderProvider(executor);
      await user.press(screen.getByRole("button", { name: "Choose comics" }));
      // Model scope retirement independently of AuthService's generation guard.
      act(() => useAuthStore.setState({ sessionScope: "scope-b" }));
      act(() => useAuthStore.setState({ sessionScope: "scope-a" }));
      await act(async () => {
        if (outcome === "result")
          picker.resolve({ canceled: false, assets: [zipAsset] });
        else picker.reject(new Error("file:///private/picker-error"));
      });

      expect(executor).not.toHaveBeenCalled();
      expect(feedback).not.toHaveBeenCalled();
      expect(getActiveNativeNotice()).toBeNull();
      expect(screen.queryByText("Choose a category")).toBeNull();
      await user.press(screen.getByRole("button", { name: "Add Comic EPUB" }));
      expect(executor).toHaveBeenCalledOnce();
    },
  );

  it.each(["result", "error"] as const)(
    "ignores a late reselect %s when the runtime makes A -> B -> A without a scope render",
    async (outcome) => {
      const user = setupUser();
      const session = receivingSession();
      const picker = deferred<DocumentPickerResult>();
      const feedback = vi.spyOn(
        actionFailure,
        "getMobileActionFailureFeedback",
      );
      uploadMocks.listSessions.mockResolvedValue({ items: [session] });
      uploadMocks.getDocumentAsync.mockReturnValueOnce(picker.promise);
      const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
      renderProvider(executor);
      await waitFor(() =>
        expect(screen.getByTestId("upload-current").props.children).toBe(
          "reselect:comic:64",
        ),
      );
      await user.press(screen.getByRole("button", { name: "Reselect" }));
      authService.setSessionScope("scope-b");
      authService.setSessionScope("scope-a");
      await act(async () => {
        if (outcome === "result")
          picker.resolve({ canceled: false, assets: [zipAsset] });
        else picker.reject(new Error("file:///private/picker-error"));
      });

      expect(executor).not.toHaveBeenCalled();
      expect(feedback).not.toHaveBeenCalled();
      expect(getActiveNativeNotice()).toBeNull();
    },
  );

  it.each(["result", "cancel", "error"] as const)(
    "does not let an older picker's %s publish or clear a newer Comic reselect",
    async (outcome) => {
      const user = setupUser();
      const session = receivingSession();
      const oldPicker = deferred<DocumentPickerResult>();
      const newPicker = deferred<DocumentPickerResult>();
      const feedback = vi.spyOn(
        actionFailure,
        "getMobileActionFailureFeedback",
      );
      uploadMocks.listSessions.mockResolvedValue({ items: [session] });
      uploadMocks.getDocumentAsync
        .mockReturnValueOnce(oldPicker.promise)
        .mockReturnValueOnce(newPicker.promise);
      const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
      renderProvider(executor);
      await waitFor(() =>
        expect(screen.getByTestId("upload-current").props.children).toBe(
          "reselect:comic:64",
        ),
      );
      await user.press(screen.getByRole("button", { name: "Choose" }));
      await user.press(screen.getByRole("button", { name: "Reselect" }));
      await act(async () => {
        if (outcome === "result")
          oldPicker.resolve({ canceled: false, assets: [asset] });
        else if (outcome === "cancel")
          oldPicker.resolve({ canceled: true, assets: null });
        else oldPicker.reject(new Error("file:///private/picker-error"));
      });
      expect(screen.queryByText("Choose a category")).toBeNull();
      expect(feedback).not.toHaveBeenCalled();
      expect(getActiveNativeNotice()).toBeNull();
      expect(executor).not.toHaveBeenCalled();

      await act(async () =>
        newPicker.resolve({ canceled: false, assets: [zipAsset] }),
      );
      expect(executor).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({
          asset: zipAsset,
          contentKind: "comic",
          inputKind: "file",
        }),
        expect.objectContaining({ session }),
      );
    },
  );

  it.each(["result", "error"] as const)(
    "ignores a retired session restore %s even when the scope string is unchanged",
    async (outcome) => {
      const restore = deferred<{ items: ContentUploadSession[] }>();
      const report = vi.spyOn(actionFailure, "reportMobileActionFailure");
      uploadMocks.listSessions.mockReturnValueOnce(restore.promise);
      const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
      renderProvider(executor);
      authService.setSessionScope("scope-b");
      authService.setSessionScope("scope-a");
      await act(async () => {
        if (outcome === "result")
          restore.resolve({ items: [receivingSession()] });
        else restore.reject(new Error("retired restore"));
      });

      expect(screen.getByText("0:0:0")).toBeTruthy();
      expect(executor).not.toHaveBeenCalled();
      expect(report).not.toHaveBeenCalled();
    },
  );

  it.each(["result", "error"] as const)(
    "ignores a native picker %s after the provider unmounts",
    async (outcome) => {
      const picker = deferred<DocumentPickerResult>();
      const feedback = vi.spyOn(
        actionFailure,
        "getMobileActionFailureFeedback",
      );
      uploadMocks.getDocumentAsync.mockReturnValueOnce(picker.promise);
      const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
      const view = renderProvider(executor);
      await setupUser().press(
        screen.getByRole("button", { name: "Choose comics" }),
      );
      view.unmount();
      await act(async () => {
        if (outcome === "result")
          picker.resolve({ canceled: false, assets: [zipAsset] });
        else picker.reject(new Error("file:///private/picker-error"));
      });

      expect(executor).not.toHaveBeenCalled();
      expect(feedback).not.toHaveBeenCalled();
      expect(getActiveNativeNotice()).toBeNull();
    },
  );

  it("does not publish retired transfer progress or batch completion into the next account", async () => {
    const oldRun = deferred<ContentUpload>();
    const executor = vi
      .fn<ContentUploadQueueExecutor<MobileContentUploadSource>>()
      .mockReturnValueOnce(oldRun.promise)
      .mockImplementation(() => new Promise<ContentUpload>(() => undefined));
    const user = setupUser();
    renderProvider(executor);
    await user.press(screen.getByRole("button", { name: "Add Comic ZIP" }));
    const oldOptions = executor.mock.calls[0]![1];
    act(() => setScope("scope-b"));
    await user.press(screen.getByRole("button", { name: "Add book" }));
    await act(async () => {
      oldOptions.onSession?.(receivingSession());
      oldOptions.onProgress?.(1024, 1024);
      oldRun.resolve({ ...upload("ready"), content_kind: "comic" });
    });

    expect(oldOptions.signal?.aborted).toBe(true);
    expect(screen.getByTestId("upload-current").props.children).toBe(
      "uploading:reading:0",
    );
    expect(screen.getByText("1:0:0")).toBeTruthy();
    expect(uploadMocks.notifyBatchCompleted).not.toHaveBeenCalled();
    expect(uploadMocks.haptic).not.toHaveBeenCalled();
  });
});
