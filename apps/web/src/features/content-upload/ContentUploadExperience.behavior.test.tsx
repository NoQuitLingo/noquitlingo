import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@noquitlingo/api";
import type {
  ContentUpload,
  ContentUploadKind,
  ContentUploadSession,
  ContentUploadWaitOptions,
} from "@noquitlingo/api";
import type {
  ContentUploadQueueExecutionOptions,
  ContentUploadQueueExecutor,
} from "@noquitlingo/shared";

const contentUploadAdapterMocks = vi.hoisted(() => ({
  cancelSession: vi.fn(),
  listSessions: vi.fn(),
  notifyBatchCompleted: vi.fn(),
  uploadAndWait: vi.fn(),
}));

vi.mock("../../api/contentUploads", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../api/contentUploads")>();
  return {
    ...actual,
    cancelContentUploadSession: contentUploadAdapterMocks.cancelSession,
    listActiveContentUploadSessions: contentUploadAdapterMocks.listSessions,
    notifyContentUploadBatchCompleted:
      contentUploadAdapterMocks.notifyBatchCompleted,
    uploadWebContentSourceAndWait: contentUploadAdapterMocks.uploadAndWait,
  };
});

import type { WebContentUploadSource } from "../../api/contentUploads";
import { ToastProvider } from "../../components/ui/Toast";
import {
  WebContentUploadPickerButton,
  WebContentUploadProvider,
  useWebContentUploads,
} from "./ContentUploadExperience";

type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T) => void;
};

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((accept) => {
    resolve = accept;
  });
  return { promise, resolve };
}

function upload(
  status: ContentUpload["status"],
  overrides: Partial<ContentUpload> = {},
): ContentUpload {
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
    ...overrides,
    content_kind: overrides.content_kind ?? "reading",
  };
}

function receivingSession(
  kind: ContentUploadKind,
  name: string,
): ContentUploadSession {
  const timestamp = "2026-09-29T00:00:00Z";
  return {
    session_id: `${kind}-session`,
    content_kind: kind,
    input_kind: "file",
    name,
    status: "receiving",
    total_size_bytes: 5,
    received_size_bytes: 2,
    file_count: 1,
    files: [
      {
        file_id: `${kind}-file`,
        ordinal: 0,
        relative_path: name,
        size_bytes: 5,
        received_size_bytes: 2,
      },
    ],
    max_chunk_bytes: 2,
    expires_at: "2026-10-01T00:00:00Z",
    upload: null,
    error: null,
    created_at: timestamp,
    updated_at: timestamp,
  };
}

function fileDragEvent(type: string, files: readonly File[]) {
  const event = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(event, "dataTransfer", {
    value: {
      dropEffect: "none",
      files,
      types: ["Files"],
    },
  });
  return event;
}

function renderExperience(
  executor: ContentUploadQueueExecutor<WebContentUploadSource>,
  comicsEnabled = true,
) {
  return render(
    <ToastProvider>
      <WebContentUploadProvider
        enabled
        scopeKey="https://api.test::account-1"
        comicsEnabled={comicsEnabled}
        executor={executor}
      >
        <main>Library</main>
      </WebContentUploadProvider>
    </ToastProvider>,
  );
}

function ShelfPicker({ destination }: { destination: ContentUploadKind }) {
  const { openFilePicker } = useWebContentUploads();
  return (
    <button onClick={() => openFilePicker(destination)}>
      Select from shelf
    </button>
  );
}

function confirmBooksDestination() {
  const dialog = screen.getByRole("dialog", { name: "Choose a category" });
  for (const radio of within(dialog).getAllByRole("radio", { name: "Books" })) {
    fireEvent.click(radio);
  }
  fireEvent.click(within(dialog).getByRole("button", { name: "Add" }));
}

describe("Web content upload experience", () => {
  beforeEach(() => {
    contentUploadAdapterMocks.cancelSession.mockReset();
    contentUploadAdapterMocks.listSessions.mockReset();
    contentUploadAdapterMocks.listSessions.mockResolvedValue({ items: [] });
    contentUploadAdapterMocks.notifyBatchCompleted.mockReset();
    contentUploadAdapterMocks.uploadAndWait.mockReset();
  });

  it("uses a plus icon and compact Add label for the primary Library action", () => {
    const onClick = vi.fn();
    render(
      <WebContentUploadPickerButton onClick={onClick} variant="primary" />,
    );

    const button = screen.getByRole("button", { name: "Add files" });
    expect(button.textContent).toBe("Add");
    expect(button.querySelector(".lucide-plus")).not.toBeNull();
    fireEvent.click(button);
    expect(onClick).toHaveBeenCalledOnce();
  });

  it("defers library refresh until every file in a batch settles", async () => {
    const requests = [deferred<ContentUpload>(), deferred<ContentUpload>()];
    let requestIndex = 0;
    contentUploadAdapterMocks.uploadAndWait.mockImplementation(
      () => requests[requestIndex++]!.promise,
    );
    render(
      <WebContentUploadProvider enabled scopeKey="https://api.test::account-1">
        <main>Library</main>
      </WebContentUploadProvider>,
    );
    const files = [
      new File(["first"], "first.epub", {
        type: "application/epub+zip",
      }),
      new File(["second"], "second.pdf", { type: "application/pdf" }),
    ];

    fireEvent(window, fileDragEvent("drop", files));
    expect(contentUploadAdapterMocks.uploadAndWait).not.toHaveBeenCalled();
    confirmBooksDestination();

    await waitFor(() =>
      expect(contentUploadAdapterMocks.uploadAndWait).toHaveBeenCalledTimes(1),
    );
    expect(
      (
        contentUploadAdapterMocks.uploadAndWait.mock.calls[0]?.[1] as
          | (ContentUploadWaitOptions & { mutationNotification?: string })
          | undefined
      )?.mutationNotification,
    ).toBe("none");

    requests[0]!.resolve(upload("ready", { original_filename: "first.epub" }));
    await waitFor(() =>
      expect(contentUploadAdapterMocks.uploadAndWait).toHaveBeenCalledTimes(2),
    );
    expect(
      contentUploadAdapterMocks.notifyBatchCompleted,
    ).not.toHaveBeenCalled();

    requests[1]!.resolve(upload("ready", { original_filename: "second.pdf" }));
    await waitFor(() =>
      expect(
        contentUploadAdapterMocks.notifyBatchCompleted,
      ).toHaveBeenCalledExactlyOnceWith("https://api.test::account-1", [
        "reading",
      ]),
    );
  });

  it("shows an icon-led drop target and starts a supported upload on release", async () => {
    const request = deferred<ContentUpload>();
    let options: ContentUploadWaitOptions | undefined;
    const executor = vi.fn(
      (
        _source: WebContentUploadSource,
        nextOptions: ContentUploadQueueExecutionOptions,
      ) => {
        options = nextOptions;
        return request.promise;
      },
    );
    renderExperience(executor);
    const file = new File(["book"], "reader.epub", {
      type: "application/epub+zip",
    });

    fireEvent(window, fileDragEvent("dragenter", [file]));

    expect(screen.getByTestId("content-upload-drop-overlay")).toBeVisible();
    expect(screen.getByText("Release to upload")).toBeVisible();
    expect(screen.getAllByRole("img")).toHaveLength(6);
    for (const format of ["EPUB", "PDF", "MP3", "MOBI", "AZW", "AZW3"]) {
      expect(screen.getByRole("img", { name: format })).toBeVisible();
    }

    fireEvent(window, fileDragEvent("drop", [file]));

    expect(screen.queryByTestId("content-upload-drop-overlay")).toBeNull();
    expect(executor).not.toHaveBeenCalled();
    confirmBooksDestination();
    expect(executor).toHaveBeenCalledWith(file, expect.any(Object));
    expect(screen.getByTestId("content-upload-progress")).toHaveTextContent(
      "Uploading",
    );
    expect(screen.getByText("reader.epub")).toBeVisible();

    act(() => {
      options?.onUpdate?.(upload("indexing"));
    });
    expect(screen.getByText("Preparing for reading")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Cancel" }),
    ).not.toBeInTheDocument();

    request.resolve(upload("ready"));
    await waitFor(() =>
      expect(screen.getByTestId("content-upload-progress")).toHaveTextContent(
        "Files added",
      ),
    );
  });

  it("classifies direct audio as an audiobook and shows committed byte progress", async () => {
    const request = deferred<ContentUpload>();
    let options: ContentUploadQueueExecutionOptions | undefined;
    const executor = vi.fn(
      (
        _source: WebContentUploadSource,
        nextOptions: ContentUploadQueueExecutionOptions,
      ) => {
        options = nextOptions;
        return request.promise;
      },
    );
    renderExperience(executor);
    const file = new File(["abcdef"], "chapter.mp3", { type: "audio/mpeg" });

    fireEvent(window, fileDragEvent("drop", [file]));

    await waitFor(() => expect(executor).toHaveBeenCalledOnce());
    expect(executor.mock.calls[0]?.[0]).toMatchObject({
      name: "chapter.mp3",
      file,
      contentKind: "audiobook",
      inputKind: "file",
      totalSizeBytes: 6,
    });
    act(() => options?.onProgress?.(3, 6));
    const progress = screen.getByTestId("content-upload-progress");
    expect(progress).toHaveTextContent("Uploading · 50%");
    expect(screen.getByText("Uploading · 50%")).toHaveClass("sr-only");
    expect(progress.querySelector('circle[pathLength="100"]')).toHaveAttribute(
      "stroke-dashoffset",
      "50",
    );

    request.resolve(
      upload("ready", {
        content_kind: "audiobook",
        format: "mp3",
        original_filename: "chapter.mp3",
      }),
    );
    await screen.findByText("Files added");
  });

  it.each([
    { kind: "audiobook", name: "chapter.m4b", format: "m4b" },
    { kind: "comic", name: "pages.cbz", format: "cbz" },
  ] as const)(
    "pauses and resumes an active $kind transfer",
    async ({ kind, name, format }) => {
      const user = userEvent.setup();
      const resumedRequest = deferred<ContentUpload>();
      let attempt = 0;
      const executor: ContentUploadQueueExecutor<WebContentUploadSource> =
        vi.fn((_source, options) => {
          attempt += 1;
          options.onPhase?.("uploading");
          if (attempt > 1) return resumedRequest.promise;
          return new Promise<ContentUpload>((_resolve, reject) => {
            options.signal?.addEventListener(
              "abort",
              () => reject(new DOMException("Paused", "AbortError")),
              { once: true },
            );
          });
        });
      renderExperience(executor);

      fireEvent(window, fileDragEvent("drop", [new File(["source"], name)]));

      await user.click(await screen.findByRole("button", { name: "Pause" }));
      expect(await screen.findByText(/Paused · 0%/)).toHaveClass("sr-only");
      expect(screen.getByRole("button", { name: "Resume" })).toBeVisible();
      await user.click(screen.getByRole("button", { name: "Resume" }));
      await waitFor(() => expect(executor).toHaveBeenCalledTimes(2));

      resumedRequest.resolve(
        upload("ready", {
          content_kind: kind,
          format,
          original_filename: name,
        }),
      );
      await screen.findByText("Files added");
    },
  );

  it("keeps one compact current-file status and closes only after completion", async () => {
    const user = userEvent.setup();
    const request = deferred<ContentUpload>();
    renderExperience(() => request.promise);
    const file = new File(["pdf"], "lesson.pdf", {
      type: "application/pdf",
    });

    fireEvent(window, fileDragEvent("drop", [file]));
    expect(screen.getByText("lesson.pdf")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Show upload details" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Hide upload details" }),
    ).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Dismiss upload status" }),
    ).toBeNull();

    request.resolve(upload("ready", { original_filename: "lesson.pdf" }));
    await screen.findByText("Files added");
    await user.click(
      screen.getByRole("button", { name: "Dismiss upload status" }),
    );
    expect(screen.queryByTestId("content-upload-progress")).toBeNull();
  });

  it("shows only the current file while a sequential batch is active", async () => {
    const requests = [deferred<ContentUpload>(), deferred<ContentUpload>()];
    let requestIndex = 0;
    const executor = vi.fn(() => requests[requestIndex++]!.promise);
    renderExperience(executor);
    const first = new File(["first"], "first.epub", {
      type: "application/epub+zip",
    });
    const second = new File(["second"], "second.pdf", {
      type: "application/pdf",
    });

    fireEvent(window, fileDragEvent("drop", [first, second]));
    confirmBooksDestination();

    expect(screen.getByText("first.epub")).toBeVisible();
    expect(screen.queryByText("second.pdf")).toBeNull();
    expect(screen.getByText("1/2")).toBeVisible();

    requests[0]!.resolve(upload("ready", { original_filename: "first.epub" }));
    await waitFor(() => expect(executor).toHaveBeenCalledTimes(2));
    expect(await screen.findByText("second.pdf")).toBeVisible();
    expect(screen.queryByText("first.epub")).toBeNull();
    expect(screen.getByText("2/2")).toBeVisible();

    requests[1]!.resolve(upload("ready", { original_filename: "second.pdf" }));
    await waitFor(() =>
      expect(screen.getByTestId("content-upload-progress")).toHaveTextContent(
        "Files added",
      ),
    );
  });

  it("requires an explicit destination for each ambiguous file before enqueueing", async () => {
    const user = userEvent.setup();
    const executor = vi.fn(async (_source: WebContentUploadSource) =>
      upload("ready"),
    );
    renderExperience(executor);
    const book = new File(["book"], "ambiguous.epub");
    const comic = new File(["pages"], "ambiguous.zip");
    fireEvent(window, fileDragEvent("drop", [book, comic]));
    const dialog = screen.getByRole("dialog", { name: "Choose a category" });
    expect(within(dialog).getByRole("button", { name: "Add" })).toBeDisabled();
    expect(executor).not.toHaveBeenCalled();
    await user.click(
      within(screen.getByRole("group", { name: "ambiguous.epub" })).getByRole(
        "radio",
        { name: "Books" },
      ),
    );
    await user.click(
      within(screen.getByRole("group", { name: "ambiguous.zip" })).getByRole(
        "radio",
        { name: "Comics" },
      ),
    );
    await user.click(within(dialog).getByRole("button", { name: "Add" }));
    await waitFor(() => expect(executor).toHaveBeenCalledTimes(2));
    expect(executor.mock.calls[0]?.[0]).toBe(book);
    expect(executor.mock.calls[1]?.[0]).toMatchObject({
      contentKind: "comic",
      inputKind: "file",
      file: comic,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("shows intentional upload cancellation without a failure or success claim", async () => {
    const user = userEvent.setup();
    let signal: AbortSignal | undefined;
    const executor = vi.fn(
      (
        _source: WebContentUploadSource,
        options: ContentUploadQueueExecutionOptions,
      ) => {
        signal = options.signal;
        return new Promise<ContentUpload>((_resolve, reject) => {
          options.signal?.addEventListener("abort", () =>
            reject(new DOMException("Canceled", "AbortError")),
          );
        });
      },
    );
    renderExperience(executor);
    fireEvent(window, fileDragEvent("drop", [new File(["pages"], "book.cbz")]));
    await user.click(await screen.findByRole("button", { name: "Cancel" }));
    expect(signal?.aborted).toBe(true);
    expect(await screen.findByText("Canceled")).toBeVisible();
    expect(screen.getByTestId("content-upload-progress")).toHaveAttribute(
      "role",
      "status",
    );
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText("Files added")).toBeNull();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Try another file" }),
    ).toBeNull();
    expect(
      contentUploadAdapterMocks.notifyBatchCompleted,
    ).not.toHaveBeenCalled();
    await user.click(
      screen.getByRole("button", { name: "Dismiss upload status" }),
    );
    expect(screen.queryByTestId("content-upload-progress")).toBeNull();
  });

  it("cancels the active and waiting book transfers without removing an accepted book", async () => {
    const executor = vi
      .fn<ContentUploadQueueExecutor<WebContentUploadSource>>()
      .mockResolvedValueOnce(upload("ready", { item_id: "first-book" }))
      .mockImplementationOnce(
        (_file, { signal }) =>
          new Promise<ContentUpload>((_, reject) => {
            signal?.addEventListener("abort", () =>
              reject(new DOMException("Canceled", "AbortError")),
            );
          }),
      );
    renderExperience(executor);
    const input = ["first.pdf", "second.pdf", "third.pdf"].map(
      (name) => new File(["pdf"], name, { type: "application/pdf" }),
    );
    fireEvent(window, fileDragEvent("drop", input));
    await screen.findByText("second.pdf");
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText(/Canceled/)).toBeVisible();
    expect(executor.mock.calls.map(([source]) => source.name)).toEqual([
      "first.pdf",
      "second.pdf",
    ]);
    expect(executor.mock.calls[1]?.[1].signal?.aborted).toBe(true);
    expect(
      contentUploadAdapterMocks.notifyBatchCompleted,
    ).toHaveBeenCalledExactlyOnceWith("https://api.test::account-1", [
      "reading",
    ]);
  });

  it("cancels an ambiguous selection without uploading any file", async () => {
    const executor = vi.fn(async () => upload("ready"));
    renderExperience(executor);
    fireEvent(
      window,
      fileDragEvent("drop", [new File(["book"], "private.epub")]),
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(executor).not.toHaveBeenCalled();
  });

  it("retires pending destination choices across account A to B to A", () => {
    const executor = vi.fn(async () => upload("ready"));
    const view = renderExperience(executor);
    fireEvent(
      window,
      fileDragEvent("drop", [new File(["book"], "private.epub")]),
    );
    expect(screen.getByRole("dialog")).toBeVisible();
    for (const scopeKey of [
      "https://api.test::account-2",
      "https://api.test::account-1",
    ]) {
      view.rerender(
        <WebContentUploadProvider
          enabled
          scopeKey={scopeKey}
          executor={executor}
        >
          <main>Library</main>
        </WebContentUploadProvider>,
      );
      expect(screen.queryByRole("dialog")).toBeNull();
    }
    expect(executor).not.toHaveBeenCalled();
  });

  it.each(["epub", "zip"])(
    "uses the Comic shelf destination for an ambiguous .%s picker file",
    async (extension) => {
      const executor = vi.fn(
        (_source: WebContentUploadSource) =>
          new Promise<ContentUpload>(() => undefined),
      );
      render(
        <WebContentUploadProvider
          enabled
          scopeKey="account-a"
          executor={executor}
        >
          <ShelfPicker destination="comic" />
        </WebContentUploadProvider>,
      );
      fireEvent.click(
        screen.getByRole("button", { name: "Select from shelf" }),
      );
      const file = new File(["pages"], `comic.${extension}`);
      fireEvent.change(screen.getByTestId("content-upload-input"), {
        target: { files: [file] },
      });
      await waitFor(() => expect(executor).toHaveBeenCalledOnce());
      expect(executor.mock.calls[0]?.[0]).toMatchObject({
        contentKind: "comic",
        inputKind: "file",
        file,
      });
      expect(screen.queryByRole("dialog")).toBeNull();
    },
  );

  it("suppresses completion notifications after auth retirement before a render", async () => {
    let epoch = 0;
    const guard = vi
      .spyOn(authService, "captureRuntimeGuard")
      .mockImplementation(() => {
        const captured = epoch;
        return () => captured === epoch;
      });
    try {
      const request = deferred<ContentUpload>();
      renderExperience(() => request.promise);
      fireEvent(
        window,
        fileDragEvent("drop", [new File(["pages"], "pages.cbz")]),
      );
      epoch++;
      request.resolve(
        upload("ready", { content_kind: "comic", format: "cbz" }),
      );
      await screen.findByText("Files added");
      expect(
        contentUploadAdapterMocks.notifyBatchCompleted,
      ).not.toHaveBeenCalled();
    } finally {
      guard.mockRestore();
    }
  });

  it("ignores a retired picker after account A to B to A", () => {
    const executor = vi.fn(() => new Promise<ContentUpload>(() => undefined));
    const view = render(
      <WebContentUploadProvider
        enabled
        scopeKey="account-a"
        executor={executor}
      >
        <ShelfPicker destination="comic" />
      </WebContentUploadProvider>,
    );
    fireEvent.click(screen.getByRole("button", { name: "Select from shelf" }));
    for (const scopeKey of ["account-b", "account-a"])
      view.rerender(
        <WebContentUploadProvider
          enabled
          scopeKey={scopeKey}
          executor={executor}
        >
          <ShelfPicker destination="comic" />
        </WebContentUploadProvider>,
      );
    fireEvent.change(screen.getByTestId("content-upload-input"), {
      target: { files: [new File(["pages"], "private.cbz")] },
    });
    expect(executor).not.toHaveBeenCalled();
  });

  it("does not apply a retired Comic picker result to a new selection", async () => {
    const executor = vi.fn(async (_source: WebContentUploadSource) =>
      upload("ready", { content_kind: "comic", format: "cbz" }),
    );
    const picker = (comicsEnabled: boolean) => (
      <WebContentUploadProvider
        enabled
        scopeKey="account-a"
        comicsEnabled={comicsEnabled}
        executor={executor}
      >
        <ShelfPicker destination="comic" />
      </WebContentUploadProvider>
    );
    const { rerender } = render(picker(true));
    fireEvent.click(screen.getByRole("button", { name: "Select from shelf" }));
    const retiredInput = screen.getByTestId("content-upload-input");
    rerender(picker(false));
    rerender(picker(true));
    fireEvent.click(screen.getByRole("button", { name: "Select from shelf" }));

    fireEvent.change(retiredInput, {
      target: { files: [new File(["old"], "retired.cbz")] },
    });
    expect(executor).not.toHaveBeenCalled();
    expect(screen.queryByTestId("content-upload-unsupported")).toBeNull();

    const selected = new File(["new"], "current.cbz");
    fireEvent.change(screen.getByTestId("content-upload-input"), {
      target: { files: [selected] },
    });
    await waitFor(() =>
      expect(executor).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ file: selected, contentKind: "comic" }),
        expect.any(Object),
      ),
    );
  });

  it("cancels a restored book transfer without asking the learner to reselect the file", async () => {
    const session = receivingSession("reading", "unfinished.epub");
    contentUploadAdapterMocks.listSessions.mockResolvedValue({
      items: [session],
    });
    contentUploadAdapterMocks.cancelSession.mockResolvedValue({
      ...session,
      status: "canceled",
    });
    const executor = vi.fn();
    renderExperience(executor);
    expect(
      await screen.findByRole("button", { name: "Select files" }),
    ).toBeVisible();
    await userEvent
      .setup()
      .click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("Canceled")).toBeVisible();
    expect(
      contentUploadAdapterMocks.cancelSession,
    ).toHaveBeenCalledExactlyOnceWith(session, expect.any(Object));
    expect(executor).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "Select files" })).toBeNull();
  });

  it("restores a Comic session, preserves its destination on reselect, and refreshes its own batch", async () => {
    const session = receivingSession("comic", "comic.zip");
    contentUploadAdapterMocks.listSessions.mockResolvedValue({
      items: [session],
    });
    const request = deferred<ContentUpload>();
    const executor = vi.fn(
      (
        _source: WebContentUploadSource,
        _options: ContentUploadQueueExecutionOptions,
      ) => request.promise,
    );
    renderExperience(executor);
    const selectFiles = await screen.findByRole("button", {
      name: "Select files",
    });
    expect(
      screen
        .getByTestId("content-upload-progress")
        .querySelector(".animate-spin"),
    ).toBeNull();
    fireEvent.click(selectFiles);
    const file = new File(["pages"], "comic.zip");
    fireEvent.change(screen.getByTestId("content-upload-input"), {
      target: { files: [file] },
    });
    await waitFor(() => expect(executor).toHaveBeenCalledOnce());
    expect(executor.mock.calls[0]?.[0]).toMatchObject({
      contentKind: "comic",
      inputKind: "file",
      file,
    });
    expect(executor.mock.calls[0]?.[1]).toMatchObject({ session });
    request.resolve(upload("ready", { content_kind: "comic", format: "zip" }));
    await waitFor(() =>
      expect(
        contentUploadAdapterMocks.notifyBatchCompleted,
      ).toHaveBeenCalledExactlyOnceWith("https://api.test::account-1", [
        "comic",
      ]),
    );
  });

  it("skips unsupported files and offers an accessible file-selection recovery", async () => {
    const executor = vi.fn(
      async (
        _source: WebContentUploadSource,
        _options: ContentUploadQueueExecutionOptions,
      ) => upload("ready"),
    );
    renderExperience(executor);
    const supported = new File(["pdf"], "lesson.pdf", {
      type: "application/pdf",
    });
    const unsupported = new File(["text"], "notes.txt", {
      type: "text/plain",
    });

    fireEvent(
      window,
      fileDragEvent("drop", [
        supported,
        unsupported,
        new File(["html"], "notes.html"),
      ]),
    );

    await waitFor(() => expect(executor).toHaveBeenCalledTimes(1));
    expect(executor.mock.calls[0]?.[0]).toBe(supported);
    const notice = screen.getByRole("alert", {
      name: "2 unsupported files skipped",
    });
    expect(notice).toHaveTextContent("2 unsupported files skipped");
    expect(
      within(notice).getByRole("button", { name: "Add files" }),
    ).toBeVisible();
  });

  it("rejects Comic-only drops when disabled and lets Add files pick an EPUB as a book", async () => {
    const executor = vi.fn(async (_file: WebContentUploadSource) =>
      upload("ready"),
    );
    renderExperience(executor, false);
    fireEvent(
      window,
      fileDragEvent("drop", [new File(["pages"], "pages.cbz")]),
    );
    expect(executor).not.toHaveBeenCalled();
    const notice = screen.getByRole("alert", {
      name: "Pick a book or audiobook",
    });

    fireEvent.click(within(notice).getByRole("button", { name: "Add files" }));
    const book = new File(["book"], "reader.epub");
    fireEvent.change(screen.getByTestId("content-upload-input"), {
      target: { files: [book] },
    });
    expect(
      screen.queryByRole("dialog", { name: "Choose a category" }),
    ).toBeNull();
    expect(executor).toHaveBeenCalledExactlyOnceWith(book, expect.any(Object));
  });

  it.each([false, true])(
    "keeps only retryable server format failures in progress (retryable: %s)",
    async (retryable) => {
      const executor = vi.fn(async () =>
        upload("failed", {
          original_filename: "mislabeled.pdf",
          error: { code: "content_upload.format_mismatch", retryable },
        }),
      );
      renderExperience(executor);
      fireEvent(
        window,
        fileDragEvent("drop", [new File(["not pdf"], "mislabeled.pdf")]),
      );

      const message = await screen.findByText("Unsupported file format");
      if (retryable) {
        const progress = screen.getByTestId("content-upload-progress");
        expect(progress).toContainElement(message);
        expect(
          within(progress).getByRole("button", { name: "Try again" }),
        ).toBeVisible();
      } else {
        expect(message.closest('[role="alert"]')).not.toBeNull();
        expect(screen.queryByTestId("content-upload-progress")).toBeNull();
        expect(screen.getAllByText("Unsupported file format")).toHaveLength(1);
      }
      expect(screen.queryByTestId("content-upload-unsupported")).toBeNull();
    },
  );
});
