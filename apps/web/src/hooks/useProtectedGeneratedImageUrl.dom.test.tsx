// @vitest-environment jsdom
import { StrictMode, Suspense, startTransition, useLayoutEffect } from "react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authService,
  GENERATED_IMAGE_MAX_BYTES,
  GENERATED_IMAGE_READ_DEADLINE_MS,
} from "@lumoralingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { useProtectedGeneratedImageUrl } from "./useProtectedGeneratedImageUrl";
import WordInspector from "../components/reading/WordInspector";

let cache: ClientReadCache;
vi.mock("../lib/webClientCache", () => ({ getWebClientCache: () => cache }));
vi.mock("../api/client", () => ({
  getWordContexts: vi.fn().mockResolvedValue([]),
  getWordUsages: vi.fn().mockResolvedValue([]),
}));
const A = "/api/generated-images/take%20heart?context_hash=0123456789abcdef";
const B = "/api/generated-images/clarity?context_hash=abcdef0123456789";
const fetchMock = vi.fn<typeof fetch>();
const createUrl = vi.fn<(blob: Blob) => string>();
const revokeUrl = vi.fn();
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
function response(
  bytes = new Uint8Array([1, 2, 3, 4]),
  headers: Record<string, string> = {},
) {
  return new Response(bytes, {
    headers: { "Content-Type": "image/png", ...headers },
  });
}
function lateBody() {
  const body = deferred<ReadableStreamReadResult<Uint8Array>>();
  const reader = {
    read: vi
      .fn()
      .mockImplementationOnce(() => body.promise)
      .mockResolvedValue({ done: true }),
    cancel: vi.fn().mockResolvedValue(undefined),
    releaseLock: vi.fn(),
  };
  const result = response();
  vi.spyOn(result.body!, "getReader").mockReturnValue(
    reader as unknown as ReadableStreamDefaultReader<Uint8Array<ArrayBuffer>>,
  );
  return { response: result, body, reader };
}
function Artwork({
  path = A,
  onCommit,
  suspended = false,
}: {
  path?: string | null;
  onCommit?: (src: string | null) => void;
  suspended?: boolean;
}) {
  const image = useProtectedGeneratedImageUrl(path);
  useLayoutEffect(() => {
    onCommit?.(document.querySelector("img")?.getAttribute("src") ?? null);
  });
  if (suspended) throw new Promise(() => {});
  return image.url ? (
    <img alt="Visualization" src={image.url} onError={image.onError} />
  ) : image.isLoading ? (
    <span>Loading</span>
  ) : (
    <button onClick={image.retry}>Try again</button>
  );
}
function activate(scope: string | null) {
  authService.setSessionScope(scope);
  cache.setScope(scope);
}
beforeEach(() => {
  cache = new ClientReadCache(createMemoryCacheStorage());
  authService.setStorage({
    getItem: (key) =>
      key === "access_token"
        ? "private-token"
        : key === "token_expiry"
          ? String(Date.now() + 300_000)
          : null,
    setItem() {},
    removeItem() {},
  });
  authService.setBaseUrl("https://backend.test");
  authService.setTokenRefreshOwner("client");
  authService.setRequestHeadersProvider(() => ({
    "X-Local-Profile": "current-runtime",
  }));
  activate("account-a");
  fetchMock.mockReset();
  createUrl.mockReset();
  revokeUrl.mockReset();
  let id = 0;
  createUrl.mockImplementation(() => `blob:generated-${++id}`);
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal(
    "URL",
    class extends URL {
      static createObjectURL = createUrl;
      static revokeObjectURL = revokeUrl;
    },
  );
});
afterEach(() => {
  cleanup();
  cache.dispose();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each(["image/png", "image/jpeg", "image/webp"])(
  "admits only completed %s bytes as a transient Blob, then cancels transport and revokes on unmount",
  async (mime) => {
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    fetchMock.mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            stream = controller;
          },
        }),
        { headers: { "Content-Type": mime, "Content-Length": "4" } },
      ),
    );
    const readCache = vi.spyOn(cache, "read");
    const view = render(<Artwork />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://backend.test${A}`);
    expect(options).toMatchObject({
      method: "GET",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
    });
    expect(new Headers(options?.headers).get("authorization")).toBe(
      "Bearer private-token",
    );
    await act(async () => {
      stream.enqueue(new Uint8Array([1, 2, 3, 4]));
      stream.close();
    });
    expect(screen.getByRole("img")).toHaveAttribute("src", "blob:generated-1");
    expect(createUrl.mock.calls[0][0]).toMatchObject({ size: 4, type: mime });
    expect(options?.signal?.aborted).toBe(true);
    view.rerender(<Artwork />);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(readCache).not.toHaveBeenCalled();
    view.unmount();
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith("blob:generated-1");
  },
);

it.each([
  null,
  "",
  "https://backend.test" + A,
  "https://provider.test" + A,
  "//provider.test" + A,
  A + "&access_token=secret",
  A + "&context_hash=abcdef0123456789",
  A + "#fragment",
  A + "\n",
  "data:image/png;base64,abc",
  "blob:old",
  A.replace("take%20heart", "%2E%2E"),
  A.replace("take%20heart", "a%2Fb"),
])("rejects untrusted sources without authorized fetch: %s", async (path) => {
  const token = vi.spyOn(authService, "getAccessToken");
  render(<Artwork path={path} />);
  await act(async () => {});
  expect(fetchMock).not.toHaveBeenCalled();
  expect(token).not.toHaveBeenCalled();
  expect(createUrl).not.toHaveBeenCalled();
});

it("requires admission, even with a valid token", async () => {
  activate(null);
  fetchMock.mockResolvedValue(response());
  render(<Artwork />);
  await act(async () => {});
  expect(fetchMock).not.toHaveBeenCalled();
  await act(async () => activate("account-a"));
  expect(await screen.findByRole("img")).toHaveAttribute(
    "src",
    "blob:generated-1",
  );
});

it.each(["source", "account", "runtime"])(
  "fences first paint and revokes before replacement on %s change",
  async (change) => {
    const next = deferred<Response>();
    fetchMock
      .mockResolvedValueOnce(response())
      .mockReturnValueOnce(next.promise);
    const onCommit = vi.fn();
    const view = render(<Artwork onCommit={onCommit} />);
    await screen.findByRole("img");
    onCommit.mockClear();
    await act(async () => {
      if (change === "account") {
        activate("account-b");
        activate("account-a");
      }
      if (change === "runtime") authService.invalidateRuntime();
      view.rerender(
        <Artwork path={change === "source" ? B : A} onCommit={onCommit} />,
      );
    });
    expect(onCommit.mock.calls[0]).toEqual([null]);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith("blob:generated-1");
    await act(async () => next.resolve(response()));
    expect(screen.getByRole("img")).toHaveAttribute("src", "blob:generated-2");
  },
);

it("aborts and cancels a late body across A -> B -> A without changing current state", async () => {
  const old = lateBody();
  fetchMock
    .mockResolvedValueOnce(old.response)
    .mockResolvedValueOnce(response());
  render(<Artwork />);
  await waitFor(() => expect(old.reader.read).toHaveBeenCalledOnce());
  await act(async () => {
    activate("account-b");
    activate("account-a");
  });
  expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(old.reader.cancel).toHaveBeenCalled();
  await screen.findByRole("img");
  await act(async () =>
    old.body.resolve({ done: false, value: new Uint8Array([4]) }),
  );
  expect(createUrl).toHaveBeenCalledOnce();
  expect(revokeUrl).not.toHaveBeenCalled();
  expect(old.reader.releaseLock).toHaveBeenCalledOnce();
});

it.each(["headers", "body"])(
  "retires pending %s on unmount, even for a noncooperative adapter",
  async (stage) => {
    const late = lateBody();
    const pending = deferred<Response>();
    fetchMock.mockReturnValue(
      stage === "headers" ? pending.promise : Promise.resolve(late.response),
    );
    const view = render(<Artwork />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    if (stage === "body")
      await waitFor(() => expect(late.reader.read).toHaveBeenCalledOnce());
    view.unmount();
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    if (stage === "headers") {
      const result = response();
      const cancel = vi.spyOn(result.body!, "cancel");
      await act(async () => pending.resolve(result));
      expect(cancel).toHaveBeenCalledOnce();
    } else {
      expect(late.reader.cancel).toHaveBeenCalled();
      await act(async () =>
        late.body.resolve({ done: false, value: new Uint8Array([4]) }),
      );
    }
    expect(createUrl).not.toHaveBeenCalled();
  },
);

it("bounds a stalled body including late completion, allowing an explicit DOM retry", async () => {
  vi.useFakeTimers();
  const old = lateBody();
  fetchMock
    .mockResolvedValueOnce(old.response)
    .mockResolvedValueOnce(response());
  render(<Artwork />);
  await act(async () => {});
  await act(async () => {
    await vi.advanceTimersByTimeAsync(GENERATED_IMAGE_READ_DEADLINE_MS);
  });
  expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(old.reader.cancel).toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  await act(async () =>
    fireEvent.click(screen.getByRole("button", { name: "Try again" })),
  );
  expect(screen.getByRole("img")).toHaveAttribute("src", "blob:generated-1");
  await act(async () =>
    old.body.resolve({ done: false, value: new Uint8Array([4]) }),
  );
  expect(createUrl).toHaveBeenCalledOnce();
});

it("revokes a failed decoded image and keeps safe retry copy", async () => {
  fetchMock.mockResolvedValue(response());
  render(<Artwork />);
  await screen.findByRole("img");
  fireEvent.error(screen.getByRole("img"));
  expect(screen.getByRole("button", { name: "Try again" })).toBeInTheDocument();
  expect(revokeUrl).toHaveBeenCalledExactlyOnceWith("blob:generated-1");
});

it("uses only the committed StrictMode owner", async () => {
  fetchMock.mockImplementation(async () => response());
  const view = render(
    <StrictMode>
      <Artwork />
    </StrictMode>,
  );
  await screen.findByRole("img");
  expect(createUrl).toHaveBeenCalledOnce();
  view.unmount();
  expect(revokeUrl).toHaveBeenCalledExactlyOnceWith("blob:generated-1");
});

it("does not revoke committed resources from an abandoned render", async () => {
  fetchMock.mockResolvedValue(response());
  const view = render(
    <Suspense fallback="Pending">
      <Artwork />
    </Suspense>,
  );
  await screen.findByRole("img");
  act(() =>
    startTransition(() =>
      view.rerender(
        <Suspense fallback="Pending">
          <Artwork path={B} suspended />
        </Suspense>,
      ),
    ),
  );
  expect(fetchMock).toHaveBeenCalledOnce();
  expect(revokeUrl).not.toHaveBeenCalled();
});

describe("bounded raster response validation", () => {
  it.each([
    ["SVG", () => response(undefined, { "Content-Type": "image/svg+xml" })],
    ["HTML", () => response(undefined, { "Content-Type": "text/html" })],
    ["missing MIME", () => new Response(new Uint8Array([1]))],
    [
      "oversize length",
      () =>
        response(undefined, {
          "Content-Length": String(GENERATED_IMAGE_MAX_BYTES + 1),
        }),
    ],
    [
      "invalid length",
      () => response(undefined, { "Content-Length": "4oops" }),
    ],
    ["negative length", () => response(undefined, { "Content-Length": "-1" })],
    ["zero length", () => response(undefined, { "Content-Length": "0" })],
    ["short body", () => response(undefined, { "Content-Length": "5" })],
    ["long body", () => response(undefined, { "Content-Length": "3" })],
    [
      "oversize body",
      () => response(new Uint8Array(GENERATED_IMAGE_MAX_BYTES + 1)),
    ],
    ["empty body", () => response(new Uint8Array())],
    [
      "missing body",
      () => new Response(null, { headers: { "Content-Type": "image/png" } }),
    ],
    ["denied", () => new Response(null, { status: 403 })],
    ["missing", () => new Response(null, { status: 404 })],
    [
      "redirected",
      () => {
        const result = response();
        Object.defineProperty(result, "redirected", { value: true });
        return result;
      },
    ],
  ] as const)(
    "rejects %s without publishing bytes or raw errors",
    async (_name, makeResponse) => {
      const result = makeResponse();
      const cancel = result.body ? vi.spyOn(result.body, "cancel") : null;
      fetchMock.mockResolvedValue(result);
      render(<Artwork />);
      await act(async () => {});
      expect(createUrl).not.toHaveBeenCalled();
      expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
      expect(
        screen.getByRole("button", { name: "Try again" }),
      ).toBeInTheDocument();
      if (cancel && !result.body?.locked && !result.bodyUsed)
        expect(cancel).toHaveBeenCalled();
    },
  );

  it("accepts exactly 16 MiB and cancels a chunked overflow", async () => {
    fetchMock.mockResolvedValueOnce(
      response(new Uint8Array(GENERATED_IMAGE_MAX_BYTES), {
        "Content-Length": String(GENERATED_IMAGE_MAX_BYTES),
      }),
    );
    const view = render(<Artwork />);
    await screen.findByRole("img");
    expect(createUrl.mock.calls[0][0].size).toBe(GENERATED_IMAGE_MAX_BYTES);
    const cancel = vi.fn();
    let chunk = 0;
    fetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(
              new Uint8Array(chunk++ === 0 ? GENERATED_IMAGE_MAX_BYTES : 1),
            );
          },
          cancel,
        }),
        { headers: { "Content-Type": "image/png" } },
      ),
    );
    view.rerender(<Artwork path={B} />);
    await waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    expect(createUrl).toHaveBeenCalledOnce();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });
});

it("retains WordInspector's loading, image alt and generation fallback without a direct backend img URL", async () => {
  const next = deferred<Response>();
  fetchMock.mockReturnValue(next.promise);
  const generate = vi.fn();
  render(
    <WordInspector
      selectedWord="clarity"
      inspectorData={null}
      isInspecting={false}
      onClose={() => {}}
      onPlayAudio={() => {}}
      onMarkAsKnown={() => {}}
      currentSentenceContext="Clarity matters."
      contextExplanation="A clear meaning."
      generatedImage={A}
      canGenerateImage
      onGenerateImage={generate}
    />,
  );
  expect(screen.getByText("Generating image…")).toBeInTheDocument();
  await act(async () => next.resolve(response()));
  const image = screen.getByAltText("AI visualization for clarity");
  expect(image).toHaveAttribute("src", "blob:generated-1");
  fireEvent.error(image);
  expect(
    screen.getByRole("button", { name: /generate visualization/i }),
  ).toBeInTheDocument();
  expect(generate).not.toHaveBeenCalled();
});
