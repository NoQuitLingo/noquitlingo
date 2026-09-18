import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ContentUpload, ContentUploadWaitOptions } from "@lumoralingo/api";

const contentUploadAdapterMocks = vi.hoisted(() => ({
  notifyBatchCompleted: vi.fn(),
  uploadAndWait: vi.fn(),
}));

vi.mock("../../api/contentUploads", async (importOriginal) => {
  const actual =
    await importOriginal<typeof import("../../api/contentUploads")>();
  return {
    ...actual,
    notifyContentUploadBatchCompleted:
      contentUploadAdapterMocks.notifyBatchCompleted,
    uploadLearningContentFileAndWait: contentUploadAdapterMocks.uploadAndWait,
  };
});

import { WebContentUploadProvider } from "./ContentUploadExperience";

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
  executor: (
    file: File,
    options: ContentUploadWaitOptions,
  ) => Promise<ContentUpload>,
) {
  return render(
    <WebContentUploadProvider
      enabled
      scopeKey="https://api.test::account-1"
      executor={executor}
    >
      <main>Library</main>
    </WebContentUploadProvider>,
  );
}

describe("Web content upload experience", () => {
  beforeEach(() => {
    contentUploadAdapterMocks.notifyBatchCompleted.mockReset();
    contentUploadAdapterMocks.uploadAndWait.mockReset();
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
      ).toHaveBeenCalledExactlyOnceWith(),
    );
  });

  it("shows an icon-led drop target and starts a supported upload on release", async () => {
    const request = deferred<ContentUpload>();
    let options: ContentUploadWaitOptions | undefined;
    const executor = vi.fn((_: File, nextOptions: ContentUploadWaitOptions) => {
      options = nextOptions;
      return request.promise;
    });
    renderExperience(executor);
    const file = new File(["book"], "reader.epub", {
      type: "application/epub+zip",
    });

    fireEvent(window, fileDragEvent("dragenter", [file]));

    expect(screen.getByTestId("content-upload-drop-overlay")).toBeVisible();
    expect(screen.getByText("Release to upload")).toBeVisible();
    expect(screen.getAllByRole("img")).toHaveLength(5);
    for (const format of ["EPUB", "PDF", "MOBI", "AZW", "AZW3"]) {
      expect(screen.getByRole("img", { name: format })).toBeVisible();
    }

    fireEvent(window, fileDragEvent("drop", [file]));

    expect(screen.queryByTestId("content-upload-drop-overlay")).toBeNull();
    expect(executor).toHaveBeenCalledWith(file, expect.any(Object));
    expect(screen.getByTestId("content-upload-progress")).toHaveTextContent(
      "Uploading",
    );
    expect(screen.getByText("reader.epub")).toBeVisible();

    act(() => {
      options?.onUpdate?.(upload("indexing"));
    });
    expect(screen.getByText("Preparing for reading")).toBeVisible();

    request.resolve(upload("ready"));
    await waitFor(() =>
      expect(screen.getByTestId("content-upload-progress")).toHaveTextContent(
        "Files added",
      ),
    );
  });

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

  it("skips unsupported files and offers an accessible file-selection recovery", async () => {
    const executor = vi.fn(
      async (_file: File, _options: ContentUploadWaitOptions) =>
        upload("ready"),
    );
    renderExperience(executor);
    const supported = new File(["pdf"], "lesson.pdf", {
      type: "application/pdf",
    });
    const unsupported = new File(["text"], "notes.txt", {
      type: "text/plain",
    });

    fireEvent(window, fileDragEvent("drop", [supported, unsupported]));

    await waitFor(() => expect(executor).toHaveBeenCalledTimes(1));
    expect(executor.mock.calls[0]?.[0]).toBe(supported);
    const notice = screen.getByTestId("content-upload-unsupported");
    expect(notice).toHaveAttribute("data-tone", "neutral");
    expect(notice).toHaveTextContent("Try another file");
    expect(notice).toHaveTextContent("notes.txt");
    expect(screen.getByRole("button", { name: "Add files" })).toBeVisible();
  });
});
