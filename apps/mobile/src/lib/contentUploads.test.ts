import { authService, type ContentUploadSession } from "@lumoralingo/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  create: vi.fn(),
  get: vi.fn(),
  list: vi.fn(),
  waitForTerminal: vi.fn(),
  sessionCreate: vi.fn(),
  sessionList: vi.fn(),
  sessionGet: vi.fn(),
  sessionAppendChunk: vi.fn(),
  sessionComplete: vi.fn(),
  sessionCancel: vi.fn(),
  sessionWaitForTerminal: vi.fn(),
  expoFetch: vi.fn(),
  nativeSize: vi.fn(),
  nativeOpen: vi.fn(),
}));

vi.mock("expo-file-system", () => ({
  FileMode: { ReadOnly: "r" },
  // A native SharedObject, not a Blob. Its slice implementation hydrates the
  // whole file in production, so fail if the adapter accidentally uses it.
  File: class ExpoFileMock {
    constructor(readonly uri: string) {}
    get size() {
      return mocks.nativeSize(this.uri);
    }
    open(mode: string) {
      return mocks.nativeOpen(this.uri, mode);
    }
    slice() {
      throw new Error("must not hydrate the entire native file");
    }
    bytesSync() {
      throw new Error("must not hydrate the entire native file");
    }
  },
}));

vi.mock("expo/fetch", () => ({ fetch: mocks.expoFetch }));

vi.mock("@lumoralingo/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lumoralingo/api")>();
  return {
    ...actual,
    contentUploadsApi: {
      create: mocks.create,
      get: mocks.get,
      list: mocks.list,
      waitForTerminal: mocks.waitForTerminal,
      sessions: {
        create: mocks.sessionCreate,
        list: mocks.sessionList,
        get: mocks.sessionGet,
        appendChunk: mocks.sessionAppendChunk,
        complete: mocks.sessionComplete,
        cancel: mocks.sessionCancel,
        waitForTerminal: mocks.sessionWaitForTerminal,
      },
    },
  };
});

import { nativeMultipartFetch } from "./nativeMultipartFetch";
import {
  MOBILE_CONTENT_UPLOAD_PICKER_MEDIA_TYPES,
  createMobileContentUploadFormData,
  getContentUpload,
  getMobileContentUploadPickerOptions,
  listContentUploads,
  createMobileContentUploadSource,
  uploadMobileContentSourceAndWait,
  uploadMobileLearningContent,
  uploadMobileLearningContentAndWait,
  waitForTerminalContentUpload,
  type MobileContentUploadAsset,
  type MobileContentUploadSource,
} from "./contentUploads";

const asset: MobileContentUploadAsset = {
  uri: "file:///cache/book.azw3",
  name: "Study.AZW3",
  mimeType: "application/octet-stream",
  size: 29,
};

const accepted = {
  upload_id: "upload-1",
  asset_id: "asset-1",
  content_kind: "reading" as const,
  status: "queued" as const,
  reused: false,
  format: "azw3",
  size_bytes: 29,
  created_at: "2026-09-17T00:00:00Z",
  updated_at: "2026-09-17T00:00:00Z",
};

const ready = { ...accepted, status: "ready" as const, item_id: "book:1" };
const audiobookReady = {
  ...ready,
  content_kind: "audiobook" as const,
  format: "mp3",
  item_id: "managed-book",
};

function uploadSession(
  overrides: Partial<ContentUploadSession> = {},
): ContentUploadSession {
  return {
    session_id: "session-1",
    content_kind: "audiobook",
    input_kind: "file",
    name: "chapter.mp3",
    status: "receiving",
    total_size_bytes: 6,
    received_size_bytes: 0,
    file_count: 1,
    files: [
      {
        file_id: "file-1",
        ordinal: 0,
        relative_path: "chapter.mp3",
        size_bytes: 6,
        received_size_bytes: 0,
      },
    ],
    max_chunk_bytes: 3,
    expires_at: "2026-09-17T12:00:00Z",
    upload: null,
    error: null,
    created_at: "2026-09-17T00:00:00Z",
    updated_at: "2026-09-17T00:00:00Z",
    ...overrides,
  };
}

function comicAsset(name: string, bytes = "abcdef"): MobileContentUploadAsset {
  return {
    name,
    uri: `file:///picked/${name}`,
    file: new File([bytes], name),
    size: bytes.length,
  };
}

function comicSession(
  name: string,
  overrides: Partial<ContentUploadSession> = {},
): ContentUploadSession {
  return uploadSession({
    content_kind: "comic",
    name,
    files: [
      {
        file_id: "file-1",
        ordinal: 0,
        relative_path: name,
        size_bytes: 6,
        received_size_bytes: 0,
      },
    ],
    ...overrides,
  });
}

function nativeHandle(
  size: number,
  read = (_offset: number, length: number): Uint8Array<ArrayBuffer> =>
    new Uint8Array(length),
) {
  const handle = {
    size: size as number | null,
    offset: 0 as number | null,
    readBytes: vi.fn((length: number) => {
      if (handle.offset === null) throw new Error("handle closed");
      const bytes = read(handle.offset, length);
      handle.offset += bytes.byteLength;
      return bytes;
    }),
    close: vi.fn(() => {
      handle.offset = null;
      handle.size = null;
    }),
  };
  return handle;
}

function mockChunks(totalSizeBytes = 6): void {
  mocks.sessionAppendChunk.mockImplementation(
    async ({ offset, body }: { offset: number; body: Blob | Uint8Array }) => ({
      file_id: "file-1",
      received_size_bytes:
        offset + (body instanceof Blob ? body.size : body.byteLength),
      session_received_size_bytes:
        offset + (body instanceof Blob ? body.size : body.byteLength),
      session_total_size_bytes: totalSizeBytes,
    }),
  );
}

function nativeTransfer(size = 6, offset = 0, maxChunk = 3) {
  const asset = { name: "book.cbz", uri: "content://provider/msf%3A42", size };
  const handle = nativeHandle(size);
  mocks.nativeOpen.mockReturnValue(handle);
  const receiving = comicSession(asset.name, {
    max_chunk_bytes: maxChunk,
    total_size_bytes: size,
    received_size_bytes: offset,
    files: [
      {
        file_id: "file-1",
        ordinal: 0,
        relative_path: asset.name,
        size_bytes: size,
        received_size_bytes: offset,
      },
    ],
  });
  mocks.sessionCreate.mockResolvedValue(receiving);
  mocks.sessionGet.mockResolvedValue(receiving);
  mockChunks(size);
  mocks.sessionComplete.mockResolvedValue({
    ...receiving,
    status: "finalizing",
  });
  mocks.sessionWaitForTerminal.mockResolvedValue({
    ...receiving,
    status: "linked",
    upload: { ...ready, content_kind: "comic" },
  });
  return { asset, handle, receiving };
}

function expectNoWrites(): void {
  expect(mocks.create).not.toHaveBeenCalled();
  expect(mocks.sessionCreate).not.toHaveBeenCalled();
  expect(mocks.sessionAppendChunk).not.toHaveBeenCalled();
  expect(mocks.sessionComplete).not.toHaveBeenCalled();
}

// Model the native multipart contract rather than Node's browser FormData:
// the third argument applies only to real Blobs, not URI-backed SharedObjects.
class NativeFormData {
  private readonly parts = new Map<string, unknown>();

  append(name: string, value: unknown, filename?: string) {
    this.parts.set(
      name,
      value instanceof Blob && filename
        ? new File([value], filename, { type: value.type })
        : value,
    );
  }

  get(name: string) {
    return this.parts.get(name) ?? null;
  }

  keys() {
    return this.parts.keys();
  }
}

describe("Mobile content upload adapter", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.resetAllMocks();
    vi.stubGlobal("FormData", NativeFormData);
    vi.spyOn(authService, "captureRuntimeGuard").mockReturnValue(() => true);
    mocks.nativeSize.mockImplementation(
      (uri: string) => new TextEncoder().encode(`native:${uri}`).byteLength,
    );
    mocks.nativeOpen.mockImplementation((uri: string) => {
      const bytes = new TextEncoder().encode(`native:${uri}`);
      return nativeHandle(bytes.byteLength, (offset, length) =>
        bytes.slice(offset, offset + length),
      );
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("provides multi-document picker options that include generic Android ebooks", () => {
    expect(MOBILE_CONTENT_UPLOAD_PICKER_MEDIA_TYPES).toContain(
      "application/octet-stream",
    );
    expect(getMobileContentUploadPickerOptions()).toEqual({
      type: [
        "application/epub+zip",
        "application/pdf",
        "application/x-mobipocket-ebook",
        "application/vnd.amazon.ebook",
        "audio/mpeg",
        "audio/mp4",
        "audio/wav",
        "application/zip",
        "application/vnd.comicbook+zip",
        "application/vnd.comicbook-rar",
        "application/vnd.rar",
        "audio/x-wav",
        "application/x-cbz",
        "application/x-cbr",
        "application/octet-stream",
      ],
      copyToCacheDirectory: false,
      multiple: true,
    });
  });

  it.each(["audio/wav", "audio/x-wav"])(
    "allows native WAV selection reported as %s without opening the grant",
    (mimeType) => {
      const wav = {
        ...asset,
        name: "Long recording.wav",
        mimeType,
        size: 2 * 1024 ** 3,
      };
      expect(getMobileContentUploadPickerOptions().type).toContain(mimeType);
      expect(createMobileContentUploadSource(wav, "audiobook")).toEqual({
        name: wav.name,
        asset: wav,
        contentKind: "audiobook",
        inputKind: "file",
        totalSizeBytes: wav.size,
      });
      expect(mocks.nativeOpen).not.toHaveBeenCalled();
      expect(() =>
        createMobileContentUploadSource(
          { ...wav, name: "Unsupported.flac" },
          "audiobook",
        ),
      ).toThrow();
    },
  );

  it.each(["application/vnd.comicbook-rar", "application/x-cbr"])(
    "allows native CBR selection reported as %s without opening the grant",
    (mimeType) => {
      const cbr = {
        ...asset,
        name: "owned-compressed.cbr",
        mimeType,
        size: 60029,
      };
      expect(getMobileContentUploadPickerOptions().type).toContain(mimeType);
      expect(createMobileContentUploadSource(cbr, "comic")).toEqual({
        name: cbr.name,
        asset: cbr,
        contentKind: "comic",
        inputKind: "file",
        totalSizeBytes: cbr.size,
      });
      expect(() =>
        createMobileContentUploadSource(
          { ...cbr, name: "Unsupported.txt" },
          "comic",
        ),
      ).toThrow();
      expect(() => createMobileContentUploadSource(cbr, "reading")).toThrow();
      expect(mocks.nativeOpen).not.toHaveBeenCalled();
    },
  );

  it.each([
    "file:///cache/book.azw3",
    "content://com.android.providers.downloads.documents/document/msf%3A42",
  ])("preserves the picker filename for native URI %s", async (uri) => {
    const formData = await createMobileContentUploadFormData({ ...asset, uri });

    expect([...formData.keys()]).toEqual(["file"]);
    expect(formData.get("file")).toEqual({
      uri,
      name: "Study.AZW3",
      type: "application/octet-stream",
    });
  });

  it("uses a safe native MIME fallback without opening the picker file", async () => {
    const formData = await createMobileContentUploadFormData({
      ...asset,
      mimeType: undefined,
    });
    expect(formData.get("file")).toEqual({
      uri: asset.uri,
      name: asset.name,
      type: "application/octet-stream",
    });
  });

  it("keeps browser File bytes and the picker display filename", async () => {
    const formData = await createMobileContentUploadFormData({
      ...asset,
      name: "Picked.epub",
      file: new File(["browser bytes"], "Original.epub", {
        type: "application/epub+zip",
      }),
    });
    const file = formData.get("file") as File;
    expect(file.name).toBe("Picked.epub");
    expect(file.type).toBe("application/epub+zip");
    await expect(file.text()).resolves.toBe("browser bytes");
  });

  it("uploads with cancellation through the shared account-aware client", async () => {
    const signal = new AbortController().signal;
    mocks.create.mockResolvedValue(accepted);

    await expect(uploadMobileLearningContent(asset, { signal })).resolves.toBe(
      accepted,
    );

    expect(mocks.create).toHaveBeenCalledOnce();
    const [formData, options] = mocks.create.mock.calls[0];
    expect((formData as FormData).get("file")).toMatchObject({
      name: "Study.AZW3",
    });
    expect(options).toEqual({
      signal,
      fetchImplementation: nativeMultipartFetch,
    });
  });

  it("leaves browser multipart on the default shared transport", async () => {
    mocks.create.mockResolvedValue(accepted);
    const signal = new AbortController().signal;
    await uploadMobileLearningContent(
      { ...asset, file: new File(["book"], "book.epub") },
      { signal },
    );
    expect(mocks.create).toHaveBeenCalledExactlyOnceWith(expect.any(FormData), {
      signal,
    });
  });

  it("continues an accepted upload through terminal status polling", async () => {
    const signal = new AbortController().signal;
    const onUpdate = vi.fn();
    mocks.create.mockResolvedValue(accepted);
    mocks.waitForTerminal.mockResolvedValue(ready);

    await expect(
      uploadMobileLearningContentAndWait(asset, {
        signal,
        pollIntervalMs: 25,
        timeoutMs: 500,
        onUpdate,
      }),
    ).resolves.toBe(ready);

    expect(mocks.create).toHaveBeenCalledWith(expect.any(FormData), {
      signal,
      fetchImplementation: nativeMultipartFetch,
    });
    expect(mocks.waitForTerminal).toHaveBeenCalledWith(accepted, {
      signal,
      pollIntervalMs: 25,
      timeoutMs: 500,
      onUpdate,
    });
  });

  it("streams bounded audiobook chunks from the picked file and resumes committed bytes", async () => {
    const pickedFile = new File(["abcdef"], "chapter.mp3", {
      type: "audio/mpeg",
    });
    const audioAsset: MobileContentUploadAsset = {
      file: pickedFile,
      uri: "file:///picked/chapter.mp3",
      name: "chapter.mp3",
      mimeType: "audio/mpeg",
      size: 6,
    };
    const source = createMobileContentUploadSource(audioAsset);
    const receiving = uploadSession({
      received_size_bytes: 2,
      files: [
        {
          file_id: "file-1",
          ordinal: 0,
          relative_path: "chapter.mp3",
          size_bytes: 6,
          received_size_bytes: 2,
        },
      ],
    });
    const finalizing = uploadSession({
      status: "finalizing",
      received_size_bytes: 6,
    });
    const linked = uploadSession({
      status: "linked",
      received_size_bytes: 6,
      upload: audiobookReady,
    });
    const onProgress = vi.fn();
    mocks.sessionAppendChunk.mockImplementation(
      async ({ offset, body }: { offset: number; body: Blob }) => ({
        session_id: "session-1",
        file_id: "file-1",
        received_size_bytes: offset + body.size,
        session_received_size_bytes: offset + body.size,
        session_total_size_bytes: 6,
      }),
    );
    mocks.sessionGet.mockResolvedValue(receiving);
    mocks.sessionComplete.mockResolvedValue(finalizing);
    mocks.sessionWaitForTerminal.mockResolvedValue(linked);

    await expect(
      uploadMobileContentSourceAndWait(source, {
        session: receiving,
        onProgress,
      }),
    ).resolves.toBe(audiobookReady);

    expect(source).toMatchObject({
      contentKind: "audiobook",
      inputKind: "file",
      totalSizeBytes: 6,
    });
    expect(
      mocks.sessionAppendChunk.mock.calls.map(([request]) => request.offset),
    ).toEqual([2, 5]);
    await expect(
      Promise.all(
        mocks.sessionAppendChunk.mock.calls.map(([request]) =>
          (request.body as Blob).text(),
        ),
      ),
    ).resolves.toEqual(["cde", "f"]);
    expect(
      mocks.sessionAppendChunk.mock.calls[0]?.[0].fetchImplementation,
    ).toEqual(expect.any(Function));
    expect(onProgress).toHaveBeenNthCalledWith(1, 5, 6);
    expect(onProgress).toHaveBeenNthCalledWith(2, 6, 6);
  });

  it("continues finalization after restart without reopening source bytes", async () => {
    const finalizing = uploadSession({
      status: "finalizing",
      received_size_bytes: 6,
    });
    const linked = uploadSession({
      status: "linked",
      received_size_bytes: 6,
      upload: audiobookReady,
    });
    mocks.sessionWaitForTerminal.mockResolvedValue(linked);
    const recoveredSource = {
      name: "chapter.mp3",
      contentKind: "audiobook",
      inputKind: "file",
      totalSizeBytes: 6,
    } as unknown as MobileContentUploadSource;

    await expect(
      uploadMobileContentSourceAndWait(recoveredSource, {
        session: finalizing,
      }),
    ).resolves.toBe(audiobookReady);

    expect(mocks.sessionAppendChunk).not.toHaveBeenCalled();
    expect(mocks.sessionComplete).not.toHaveBeenCalled();
  });

  it("retains EPUB/ZIP defaults and accepts explicit overlapping destinations", () => {
    const epub = comicAsset("book.epub");
    const zip = comicAsset("book.zip");
    expect(createMobileContentUploadSource(epub)).toBe(epub);
    expect(createMobileContentUploadSource(epub, "reading")).toBe(epub);
    expect(createMobileContentUploadSource(zip)).toMatchObject({
      contentKind: "audiobook",
      inputKind: "zip",
    });
    expect(createMobileContentUploadSource(zip, "audiobook")).toMatchObject({
      contentKind: "audiobook",
      inputKind: "zip",
    });
    for (const asset of [epub, zip]) {
      expect(createMobileContentUploadSource(asset, "comic")).toEqual({
        name: asset.name,
        asset,
        totalSizeBytes: 6,
        contentKind: "comic",
        inputKind: "file",
      });
    }
    for (const extension of ["cbz", "cbr", "rar"]) {
      expect(
        createMobileContentUploadSource(comicAsset(`book.${extension}`)),
      ).toMatchObject({ contentKind: "comic", inputKind: "file" });
    }
  });

  it.each([
    ["book.epub", "audiobook"],
    ["book.zip", "reading"],
    ["book.pdf", "comic"],
    ["book.7z", "comic"],
    ["book.mp3", "comic"],
    ["book.cbz", "reading"],
    ["book.cbr", "audiobook"],
  ] as const)(
    "rejects %s for %s rather than rerouting",
    (name, destination) => {
      expect(() =>
        createMobileContentUploadSource(comicAsset(name), destination),
      ).toThrow(
        expect.objectContaining({
          code: "content_upload.unsupported_format",
          retryable: false,
        }),
      );
      expectNoWrites();
    },
  );

  it.each(["cbz", "cbr", "rar", "zip", "epub"])(
    "creates and streams %s as one Comic file session",
    async (format) => {
      const asset = comicAsset(`book.${format}`);
      const receiving = comicSession(asset.name);
      const finalizing = { ...receiving, status: "finalizing" as const };
      const comicReady = { ...ready, content_kind: "comic" as const, format };
      const linked = {
        ...receiving,
        status: "linked" as const,
        upload: comicReady,
      };
      const signal = new AbortController().signal;
      const onSession = vi.fn();
      const onProgress = vi.fn();
      const onPhase = vi.fn();
      mocks.sessionCreate.mockResolvedValue(receiving);
      mockChunks();
      mocks.sessionComplete.mockResolvedValue(finalizing);
      mocks.sessionWaitForTerminal.mockImplementation(
        async (_session, options) => {
          options.onUpdate({
            ...linked,
            upload: { ...comicReady, status: "indexing" },
          });
          return linked;
        },
      );
      await expect(
        uploadMobileContentSourceAndWait(
          createMobileContentUploadSource(asset, "comic"),
          {
            signal,
            pollIntervalMs: 5,
            timeoutMs: 500,
            mutationNotification: "none",
            onSession,
            onProgress,
            onPhase,
          },
        ),
      ).resolves.toBe(comicReady);
      expect(mocks.create).not.toHaveBeenCalled();
      expect(mocks.sessionCreate).toHaveBeenCalledExactlyOnceWith(
        {
          content_kind: "comic",
          input_kind: "file",
          name: asset.name,
          files: [{ relative_path: asset.name, size_bytes: 6 }],
        },
        { signal },
      );
      expect(
        mocks.sessionAppendChunk.mock.calls.map(([request]) => request.offset),
      ).toEqual([0, 3]);
      await expect(
        Promise.all(
          mocks.sessionAppendChunk.mock.calls.map(([request]) =>
            request.body.text(),
          ),
        ),
      ).resolves.toEqual(["abc", "def"]);
      expect(
        mocks.sessionAppendChunk.mock.calls.every(
          ([request]) =>
            request.signal === signal &&
            typeof request.fetchImplementation === "function",
        ),
      ).toBe(true);
      expect(onProgress.mock.calls).toEqual([
        [3, 6],
        [6, 6],
      ]);
      expect(onSession).toHaveBeenCalledWith(finalizing);
      expect(onPhase.mock.calls).toEqual([
        ["uploading"],
        ["checking"],
        ["indexing"],
      ]);
      expect(mocks.sessionComplete).toHaveBeenCalledExactlyOnceWith(
        receiving.session_id,
        { signal },
      );
      expect(mocks.sessionWaitForTerminal).toHaveBeenCalledWith(
        finalizing,
        expect.objectContaining({
          signal,
          pollIntervalMs: 5,
          timeoutMs: 500,
          mutationNotification: "none",
        }),
      );
    },
  );

  it("reads bounded bytes directly from a native grant with unknown picker size", async () => {
    const asset = { name: "book.cbz", uri: "content://provider/book.cbz" };
    const bytes = `native:${asset.uri}`;
    const receiving = comicSession(asset.name, {
      total_size_bytes: bytes.length,
      files: [
        {
          file_id: "file-1",
          ordinal: 0,
          relative_path: asset.name,
          size_bytes: bytes.length,
          received_size_bytes: 0,
        },
      ],
    });
    mocks.sessionCreate.mockResolvedValue(receiving);
    mockChunks(bytes.length);
    mocks.sessionComplete.mockResolvedValue({
      ...receiving,
      status: "finalizing",
    });
    mocks.sessionWaitForTerminal.mockResolvedValue({
      ...receiving,
      status: "linked",
      upload: { ...ready, content_kind: "comic" },
    });
    await uploadMobileContentSourceAndWait(
      createMobileContentUploadSource(asset),
    );
    expect(mocks.sessionCreate).toHaveBeenCalledWith(
      expect.objectContaining({
        files: [{ relative_path: asset.name, size_bytes: bytes.length }],
      }),
      expect.anything(),
    );
    const chunks = await Promise.all(
      mocks.sessionAppendChunk.mock.calls.map(([request]) =>
        new Response(request.body).text(),
      ),
    );
    expect(chunks.join("")).toBe(bytes);
    expect(chunks.every((chunk) => chunk.length <= 3)).toBe(true);
    expect(mocks.nativeOpen).toHaveBeenCalledExactlyOnceWith(asset.uri, "r");
    expect(
      mocks.nativeOpen.mock.results[0]!.value.close,
    ).toHaveBeenCalledOnce();
    const fetchImplementation =
      mocks.sessionAppendChunk.mock.calls[0][0].fetchImplementation;
    await fetchImplementation("https://backend.test/chunk", {
      method: "PATCH",
    });
    expect(mocks.expoFetch).toHaveBeenCalledExactlyOnceWith(
      "https://backend.test/chunk",
      { method: "PATCH" },
    );
  });

  it("bounds a 2 GiB grant to 4 MiB reads and resumes at the server offset", async () => {
    const maximum = 4 * 1024 * 1024;
    const size = 2 * 1024 ** 3;
    const offset = size - maximum - 9;
    const { asset, handle, receiving } = nativeTransfer(size, offset, size);
    mocks.sessionComplete.mockImplementation(async () => {
      expect(handle.close).toHaveBeenCalledOnce();
      return { ...receiving, status: "finalizing" };
    });
    await uploadMobileContentSourceAndWait(
      createMobileContentUploadSource(asset),
      {
        session: {
          ...receiving,
          received_size_bytes: 0,
          files: [{ ...receiving.files[0]!, received_size_bytes: 0 }],
        },
      },
    );
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.nativeOpen).toHaveBeenCalledExactlyOnceWith(asset.uri, "r");
    expect(handle.readBytes.mock.calls).toEqual([[maximum], [9]]);
    expect(
      mocks.sessionAppendChunk.mock.calls.map(([request]) => [
        request.offset,
        request.body.byteLength,
      ]),
    ).toEqual([
      [offset, maximum],
      [size - 9, 9],
    ]);
    expect(handle.close).toHaveBeenCalledOnce();
  });

  it.each([0, -1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1])(
    "rejects an invalid chunk maximum %s before opening the grant",
    async (maximum) => {
      const { asset } = nativeTransfer(6, 0, maximum);
      await expect(
        uploadMobileContentSourceAndWait(
          createMobileContentUploadSource(asset),
        ),
      ).rejects.toMatchObject({ code: "response.invalid" });
      expect(mocks.nativeOpen).not.toHaveBeenCalled();
      expect(mocks.sessionAppendChunk).not.toHaveBeenCalled();
      expect(mocks.sessionComplete).not.toHaveBeenCalled();
    },
  );

  it.each([-1, 0.5, NaN, 7])(
    "rejects invalid committed offset %s before native I/O",
    async (offset) => {
      const { asset } = nativeTransfer(6, offset);
      await expect(
        uploadMobileContentSourceAndWait(
          createMobileContentUploadSource(asset),
        ),
      ).rejects.toMatchObject({ code: "response.invalid" });
      expect(mocks.nativeOpen).not.toHaveBeenCalled();
      expect(mocks.sessionAppendChunk).not.toHaveBeenCalled();
      expect(mocks.sessionComplete).not.toHaveBeenCalled();
    },
  );

  it.each(["short", "padded-eof", "read-error"])(
    "closes the handle and refuses %s before sending bytes",
    async (fault) => {
      const { asset, handle } = nativeTransfer();
      handle.readBytes.mockImplementationOnce(() => {
        if (fault === "read-error")
          throw new Error("synthetic native read failure");
        handle.offset = 2;
        return new Uint8Array(fault === "short" ? 2 : 3);
      });
      await expect(
        uploadMobileContentSourceAndWait(
          createMobileContentUploadSource(asset),
        ),
      ).rejects.toThrow();
      expect(handle.close).toHaveBeenCalledOnce();
      expect(mocks.sessionAppendChunk).not.toHaveBeenCalled();
      expect(mocks.sessionComplete).not.toHaveBeenCalled();
    },
  );

  it.each(["before-read", "after-read", "after-send"])(
    "rejects size changes %s and closes the native handle",
    async (phase) => {
      const { asset, handle } = nativeTransfer();
      if (phase === "before-read") handle.size = 5;
      if (phase === "after-read")
        handle.readBytes.mockImplementationOnce((length) => {
          handle.size = 7;
          handle.offset = length;
          return new Uint8Array(length);
        });
      await expect(
        uploadMobileContentSourceAndWait(
          createMobileContentUploadSource(asset),
          {
            onProgress: () => {
              if (phase === "after-send") handle.size = 7;
            },
          },
        ),
      ).rejects.toMatchObject({ code: "content_upload.source_mismatch" });
      expect(handle.close).toHaveBeenCalledOnce();
      expect(mocks.sessionAppendChunk).toHaveBeenCalledTimes(
        phase === "after-send" ? 1 : 0,
      );
      expect(mocks.sessionComplete).not.toHaveBeenCalled();
    },
  );

  it.each(["offset", "file", "total", "aggregate"])(
    "rejects an inconsistent %s acknowledgement without looping or completing",
    async (field) => {
      const { asset, handle } = nativeTransfer();
      mocks.sessionAppendChunk.mockResolvedValue({
        file_id: field === "file" ? "other-file" : "file-1",
        received_size_bytes: field === "offset" ? 0 : 3,
        session_received_size_bytes: field === "aggregate" ? 0 : 3,
        session_total_size_bytes: field === "total" ? 7 : 6,
      });
      await expect(
        uploadMobileContentSourceAndWait(
          createMobileContentUploadSource(asset),
        ),
      ).rejects.toMatchObject({ code: "response.invalid" });
      expect(handle.readBytes).toHaveBeenCalledTimes(1);
      expect(handle.close).toHaveBeenCalledOnce();
      expect(mocks.sessionAppendChunk).toHaveBeenCalledTimes(1);
      expect(mocks.sessionComplete).not.toHaveBeenCalled();
    },
  );

  it.each(["cancel", "account", "transport"])(
    "drains a pending chunk before closing on %s",
    async (reason) => {
      const { asset, handle } = nativeTransfer();
      let current = true;
      vi.mocked(authService.captureRuntimeGuard).mockReturnValue(() => current);
      const controller = new AbortController();
      let resolve!: (value: unknown) => void;
      let reject!: (error: Error) => void;
      mocks.sessionAppendChunk.mockImplementation(
        () =>
          new Promise((yes, no) => {
            resolve = yes;
            reject = no;
          }),
      );
      const transfer = uploadMobileContentSourceAndWait(
        createMobileContentUploadSource(asset),
        { signal: controller.signal },
      );
      const failed = expect(transfer).rejects.toMatchObject({
        name:
          reason === "cancel"
            ? "AbortError"
            : reason === "account"
              ? "AuthRuntimeChangedError"
              : "Error",
      });
      await vi.waitFor(() =>
        expect(mocks.sessionAppendChunk).toHaveBeenCalledOnce(),
      );
      if (reason === "cancel") controller.abort();
      if (reason === "account") current = false;
      expect(handle.close).not.toHaveBeenCalled();
      if (reason === "transport")
        reject(new Error("synthetic transport failure"));
      else
        resolve({
          file_id: "file-1",
          received_size_bytes: 3,
          session_received_size_bytes: 3,
          session_total_size_bytes: 6,
        });
      await failed;
      expect(handle.readBytes).toHaveBeenCalledOnce();
      expect(handle.close).toHaveBeenCalledOnce();
      expect(mocks.sessionComplete).not.toHaveBeenCalled();
    },
  );

  it("resumes Comic EPUB from refreshed committed offsets without changing destination", async () => {
    const asset = comicAsset("book.epub");
    const stale = comicSession(asset.name);
    const receiving = {
      ...stale,
      received_size_bytes: 2,
      files: [{ ...stale.files[0], received_size_bytes: 2 }],
    };
    mocks.sessionGet.mockResolvedValue(receiving);
    mockChunks();
    mocks.sessionComplete.mockResolvedValue({
      ...receiving,
      status: "finalizing",
    });
    mocks.sessionWaitForTerminal.mockResolvedValue({
      ...receiving,
      status: "linked",
      upload: { ...ready, content_kind: "comic" },
    });
    await uploadMobileContentSourceAndWait(
      createMobileContentUploadSource(asset, "comic"),
      { session: stale },
    );
    expect(mocks.sessionGet).toHaveBeenCalledExactlyOnceWith(stale.session_id, {
      signal: undefined,
    });
    expect(
      mocks.sessionAppendChunk.mock.calls.map(([request]) => request.offset),
    ).toEqual([2, 5]);
    await expect(
      Promise.all(
        mocks.sessionAppendChunk.mock.calls.map(([request]) =>
          request.body.text(),
        ),
      ),
    ).resolves.toEqual(["cde", "f"]);
    expect(mocks.sessionCreate).not.toHaveBeenCalled();
    expect(mocks.create).not.toHaveBeenCalled();
  });

  it.each([
    ["book.epub", "reading", "comic", "file"],
    ["book.zip", "audiobook", "comic", "file"],
    ["book.zip", "comic", "audiobook", "zip"],
    ["book.zip", "comic", "comic", "zip"],
    ["book.zip", "audiobook", "audiobook", "file"],
  ] as const)(
    "rejects receiving %s (%s) against %s/%s with zero writes",
    async (name, destination, contentKind, inputKind) => {
      const receiving = comicSession(name, {
        content_kind: contentKind,
        input_kind: inputKind,
      });
      await expect(
        uploadMobileContentSourceAndWait(
          createMobileContentUploadSource(comicAsset(name), destination),
          { session: receiving },
        ),
      ).rejects.toMatchObject({ code: "content_upload.source_mismatch" });
      expectNoWrites();
    },
  );

  it.each(["name", "size", "server-kind", "server-input"])(
    "rejects a reselected %s mismatch before any chunk",
    async (mismatch) => {
      const receiving = comicSession("book.zip");
      mocks.sessionGet.mockResolvedValue({
        ...receiving,
        ...(mismatch === "server-kind" ? { content_kind: "audiobook" } : {}),
        ...(mismatch === "server-input" ? { input_kind: "zip" } : {}),
      });
      const asset = comicAsset(
        mismatch === "name" ? "other.zip" : "book.zip",
        mismatch === "size" ? "wrong" : "abcdef",
      );
      await expect(
        uploadMobileContentSourceAndWait(
          createMobileContentUploadSource(asset, "comic"),
          { session: receiving },
        ),
      ).rejects.toMatchObject({ code: "content_upload.source_mismatch" });
      expectNoWrites();
    },
  );

  it.each(["comic", "audiobook"] as const)(
    "polls a restored finalizing %s placeholder without picker bytes",
    async (contentKind) => {
      const finalizing = uploadSession({
        content_kind: contentKind,
        name: "Restored source",
        status: "finalizing",
      });
      const placeholder = {
        name: finalizing.name,
        contentKind,
        inputKind: "file",
      } as MobileContentUploadSource;
      Object.defineProperty(placeholder, "asset", {
        get() {
          throw new Error("picker bytes unavailable");
        },
      });
      const completed = { ...ready, content_kind: contentKind };
      mocks.sessionWaitForTerminal.mockResolvedValue({
        ...finalizing,
        status: "linked",
        upload: completed,
      });
      await expect(
        uploadMobileContentSourceAndWait(placeholder, { session: finalizing }),
      ).resolves.toBe(completed);
      expectNoWrites();
      expect(mocks.sessionGet).not.toHaveBeenCalled();
      expect(mocks.sessionWaitForTerminal).toHaveBeenCalledOnce();
    },
  );

  it("uses domain-neutral failure metadata without backend detail", async () => {
    await expect(
      uploadMobileContentSourceAndWait(comicAsset("book.cbz"), {
        session: comicSession("book.cbz", { status: "failed", error: null }),
      }),
    ).rejects.toMatchObject({
      code: "content_upload.session_failed",
      message: "The content could not be added.",
      retryable: false,
    });
    expectNoWrites();
  });

  it.each(["cancel", "account"] as const)(
    "stops comic chunks on %s and never completes a retired run",
    async (reason) => {
      let current = true;
      vi.mocked(authService.captureRuntimeGuard).mockReturnValue(() => current);
      const controller = new AbortController();
      const receiving = comicSession("book.cbz");
      mocks.sessionCreate.mockResolvedValue(receiving);
      mockChunks();
      const onProgress = vi.fn(() => {
        if (reason === "cancel") controller.abort();
        else current = false;
      });
      await expect(
        uploadMobileContentSourceAndWait(
          createMobileContentUploadSource(comicAsset("book.cbz")),
          { signal: controller.signal, onProgress },
        ),
      ).rejects.toMatchObject({
        name: reason === "cancel" ? "AbortError" : "AuthRuntimeChangedError",
      });
      expect(mocks.sessionAppendChunk).toHaveBeenCalledTimes(1);
      expect(mocks.sessionComplete).not.toHaveBeenCalled();
      expect(mocks.sessionWaitForTerminal).not.toHaveBeenCalled();
    },
  );

  it("exposes status, history, removal, and standalone polling without UI state", async () => {
    const signal = new AbortController().signal;
    await getContentUpload("upload-1", { signal });
    await listContentUploads({ limit: 12, cursor: "next", signal });
    await waitForTerminalContentUpload(accepted, { signal });

    expect(mocks.get).toHaveBeenCalledWith("upload-1", { signal });
    expect(mocks.list).toHaveBeenCalledWith({
      limit: 12,
      cursor: "next",
      signal,
    });
    expect(mocks.waitForTerminal).toHaveBeenCalledWith(accepted, { signal });
  });
});
