import { StrictMode, Suspense, startTransition, useLayoutEffect } from "react";
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "@lumoralingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { useProtectedAvatarUrl } from "./useProtectedAvatarUrl";
import { uploadAvatar } from "../api/auth";
import * as avatarApi from "../api/auth";

let cache: ClientReadCache;
vi.mock("../lib/webClientCache", () => ({ getWebClientCache: () => cache }));

const A = "/api/auth/avatars/11111111-1111-4111-8111-111111111111";
const B = "/api/auth/avatars/22222222-2222-4222-8222-222222222222";
const MAX_BYTES = 2 * 1024 * 1024;
const fetchMock = vi.fn<typeof fetch>();
const createUrl = vi.fn<(blob: Blob) => string>();
const revokeUrl = vi.fn();
const decodeImage = vi.fn<() => Promise<void>>();

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function response(
  bytes = new Uint8Array([82, 73, 70, 70]),
  headers: Record<string, string> = {},
) {
  return new Response(bytes, {
    headers: { "Content-Type": "image/webp", ...headers },
  });
}

function lateBody() {
  // A non-cooperative body adapter makes the post-await ownership check observable.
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

function Avatar({
  path = A,
  onCommit,
  suspended = false,
}: {
  path?: string | null;
  onCommit?: (src: string | null) => void;
  suspended?: boolean;
}) {
  const url = useProtectedAvatarUrl(path);
  useLayoutEffect(() => {
    onCommit?.(document.querySelector("img")?.getAttribute("src") ?? null);
  });
  if (suspended) throw new Promise(() => {});
  return url ? <img alt="Avatar" src={url} /> : <span>AL</span>;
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
        ? "private-avatar-token"
        : key === "token_expiry"
          ? String(Date.now() + 300_000)
          : null,
    setItem() {},
    removeItem() {},
  });
  authService.setBaseUrl("https://api.example.test");
  authService.setRequestHeadersProvider(() => ({ "Accept-Language": "en-US" }));
  activate("account-a");
  fetchMock.mockReset();
  createUrl.mockReset();
  revokeUrl.mockReset();
  decodeImage.mockReset().mockResolvedValue(undefined);
  vi.stubGlobal(
    "Image",
    class {
      src = "";
      decode = decodeImage;
      removeAttribute() {
        this.src = "";
      }
    },
  );
  let id = 0;
  createUrl.mockImplementation(() => `blob:protected-avatar-${++id}`);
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
  vi.unstubAllGlobals();
});

describe("useProtectedAvatarUrl DOM ownership", () => {
  it("forwards upload cancellation through the Web wrapper and rejects late JSON", async () => {
    const body = deferred<unknown>();
    const uploaded = Response.json({ username: "Retired" });
    const json = vi.spyOn(uploaded, "json").mockReturnValue(body.promise);
    fetchMock.mockResolvedValue(uploaded);
    const controller = new AbortController();
    const pending = uploadAvatar(new FormData(), { signal: controller.signal });
    const rejected = expect(pending).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    await waitFor(() => expect(json).toHaveBeenCalledOnce());
    expect(fetchMock.mock.calls[0][1]?.signal).toBe(controller.signal);
    activate("account-b");
    activate("account-a");
    body.resolve({ username: "Retired" });
    await rejected;
  });

  it("renders initials when the profile has no avatar field", () => {
    function WithoutAvatar() {
      const url = useProtectedAvatarUrl();
      return url ? <img alt="Avatar" src={url} /> : <span>AL</span>;
    }
    render(<WithoutAvatar />);
    expect(screen.getByText("AL")).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps initials through the authenticated body and image decode", async () => {
    const decoding = Promise.withResolvers<void>();
    decodeImage.mockReturnValueOnce(decoding.promise);
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    fetchMock.mockResolvedValue(
      new Response(
        new ReadableStream({
          start(controller) {
            stream = controller;
          },
        }),
        {
          headers: {
            "Content-Type": "image/webp",
            "Content-Length": "4",
            "Cache-Control": "private, no-store",
          },
        },
      ),
    );
    const view = render(<Avatar />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByText("AL")).toBeInTheDocument();
    const [url, options] = fetchMock.mock.calls[0];
    expect(url).toBe(`https://api.example.test${A}`);
    expect(options).toMatchObject({
      method: "GET",
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
    });
    expect(new Headers(options?.headers).get("authorization")).toBe(
      "Bearer private-avatar-token",
    );
    expect(new Headers(options?.headers).get("accept")).toBe("image/webp");
    await act(async () => {
      stream.enqueue(new Uint8Array([82, 73, 70, 70]));
      stream.close();
    });
    await waitFor(() => expect(decodeImage).toHaveBeenCalledOnce());
    expect(screen.getByText("AL")).toBeVisible();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    await act(async () => decoding.resolve());
    expect(screen.getByRole("img")).toHaveAttribute(
      "src",
      "blob:protected-avatar-1",
    );
    expect(createUrl.mock.calls[0][0]).toMatchObject({
      size: 4,
      type: "image/webp",
    });
    view.rerender(<Avatar />);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(revokeUrl).not.toHaveBeenCalled();
    view.unmount();
    expect(revokeUrl).not.toHaveBeenCalled();
    cache.setScope(null);
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith(
      "blob:protected-avatar-1",
    );
  });

  it("does not publish a retired decode or replace initials with a broken image", async () => {
    const retired = Promise.withResolvers<void>();
    decodeImage
      .mockReturnValueOnce(retired.promise)
      .mockRejectedValueOnce(new Error("Invalid WebP"));
    fetchMock
      .mockResolvedValueOnce(response())
      .mockResolvedValueOnce(response());
    const view = render(<Avatar />);
    await waitFor(() => expect(decodeImage).toHaveBeenCalledOnce());
    view.rerender(<Avatar path={B} />);
    await waitFor(() =>
      expect(revokeUrl).toHaveBeenCalledWith("blob:protected-avatar-2"),
    );
    expect(revokeUrl).toHaveBeenCalledWith("blob:protected-avatar-1");
    await act(async () => retired.resolve());
    expect(screen.getByText("AL")).toBeVisible();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });

  it("retries a failed avatar once per focus or visibility visit across mounted consumers", async () => {
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(false);
    const focused = vi.spyOn(document, "hasFocus").mockReturnValue(true);
    fetchMock
      .mockRejectedValueOnce(new TypeError("Disconnected"))
      .mockRejectedValueOnce(new TypeError("Still disconnected"))
      .mockResolvedValueOnce(response());
    try {
      const view = render(
        <>
          <Avatar />
          <Avatar />
        </>,
      );
      await act(async () => {});
      expect(fetchMock).toHaveBeenCalledOnce();
      expect(screen.getAllByText("AL")).toHaveLength(2);

      await act(async () => {
        window.dispatchEvent(new Event("blur"));
        window.dispatchEvent(new Event("focus"));
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("focus"));
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);

      hidden.mockReturnValue(true);
      document.dispatchEvent(new Event("visibilitychange"));
      hidden.mockReturnValue(false);
      await act(async () => {
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("focus"));
      });
      expect(
        await screen.findAllByRole("img", { name: "Avatar" }),
      ).toHaveLength(2);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(createUrl).toHaveBeenCalledOnce();
      view.unmount();
    } finally {
      hidden.mockRestore();
      focused.mockRestore();
    }
  });

  it("keeps the admitted avatar painted on route remount without another fetch", async () => {
    fetchMock
      .mockResolvedValueOnce(response())
      .mockReturnValue(new Promise(() => {}));
    const onCommit = vi.fn();
    const view = render(<Avatar key="stats" onCommit={onCommit} />);
    await screen.findByRole("img");
    const source = screen.getByRole("img").getAttribute("src");
    onCommit.mockClear();

    view.rerender(<Avatar key="settings" onCommit={onCommit} />);

    expect(onCommit.mock.calls[0]).toEqual([source]);
    expect(screen.getByRole("img")).toHaveAttribute("src", source);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(revokeUrl).not.toHaveBeenCalled();
  });

  it("shares one private image across concurrent account surfaces and retires it on logout", async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValue(pending.promise);
    render(
      <>
        <Avatar />
        <Avatar />
      </>,
    );
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    await act(async () => {
      pending.resolve(response());
    });
    expect(screen.getAllByRole("img")).toHaveLength(2);
    expect(createUrl).toHaveBeenCalledOnce();
    await act(async () => {
      activate(null);
    });
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith(
      "blob:protected-avatar-1",
    );
  });

  it.each([
    `https://foreign.example${A}`,
    `https://api.example.test${A}`,
    `//api.example.test${A}`,
    `${A}?token=secret`,
    `${A}?access_token=secret`,
    `${A}#fragment`,
    `${A}/`,
    `${A}\n`,
    "/api/auth/avatars/not-a-uuid",
    "/api/auth/avatars/AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA",
    "data:image/webp;base64,UklGRg==",
    "blob:old-avatar",
    "/api/auth/avatars/%31" + A.slice(19),
  ])(
    "rejects noncanonical input without a network request: %s",
    async (path) => {
      render(<Avatar path={path} />);
      await act(async () => {});
      expect(fetchMock).not.toHaveBeenCalled();
      expect(createUrl).not.toHaveBeenCalled();
      expect(screen.getByText("AL")).toBeInTheDocument();
    },
  );

  it("requires current cache admission, even with an available bearer", async () => {
    activate(null);
    fetchMock.mockResolvedValue(response());
    render(<Avatar />);
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => {
      activate("account-a");
    });
    expect(await screen.findByRole("img")).toHaveAttribute(
      "src",
      "blob:protected-avatar-1",
    );
  });

  it("suppresses and revokes the previous URL before replacement effects publish", async () => {
    const next = deferred<Response>();
    fetchMock
      .mockResolvedValueOnce(response())
      .mockReturnValueOnce(next.promise);
    const onCommit = vi.fn();
    const view = render(<Avatar onCommit={onCommit} />);
    await screen.findByRole("img");
    onCommit.mockClear();
    view.rerender(<Avatar path={B} onCommit={onCommit} />);
    expect(onCommit.mock.calls[0]).toEqual([null]);
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith(
      "blob:protected-avatar-1",
    );
    await act(async () => {
      next.resolve(response());
    });
    expect(screen.getByRole("img")).toHaveAttribute(
      "src",
      "blob:protected-avatar-2",
    );
  });

  it("retires a late body across A -> B -> A without publishing over the new avatar", async () => {
    const old = lateBody();
    fetchMock
      .mockResolvedValueOnce(old.response)
      .mockResolvedValueOnce(response());
    render(<Avatar />);
    await waitFor(() => expect(old.reader.read).toHaveBeenCalledOnce());
    const oldSignal = fetchMock.mock.calls[0][1]?.signal;
    await act(async () => {
      activate("account-b");
      activate("account-a");
    });
    expect(oldSignal?.aborted).toBe(true);
    expect(old.reader.cancel).toHaveBeenCalled();
    expect(await screen.findByRole("img")).toHaveAttribute(
      "src",
      "blob:protected-avatar-1",
    );
    await act(async () => {
      old.body.resolve({ done: false, value: new Uint8Array([1, 2, 3, 4]) });
    });
    expect(createUrl).toHaveBeenCalledOnce();
    expect(revokeUrl).not.toHaveBeenCalled();
    expect(screen.getByRole("img")).toHaveAttribute(
      "src",
      "blob:protected-avatar-1",
    );
    expect(old.reader.releaseLock).toHaveBeenCalledOnce();
  });

  it("suppresses an admitted blob during A -> B -> A before passive effects", async () => {
    const pending = deferred<Response>();
    fetchMock
      .mockResolvedValueOnce(response())
      .mockReturnValueOnce(pending.promise);
    const onCommit = vi.fn();
    render(<Avatar onCommit={onCommit} />);
    await screen.findByRole("img");
    onCommit.mockClear();
    await act(async () => {
      activate("account-b");
      activate("account-a");
    });
    expect(onCommit.mock.calls[0]).toEqual([null]);
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith(
      "blob:protected-avatar-1",
    );
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    await act(async () => {
      pending.resolve(response());
    });
    expect(screen.getByRole("img")).toHaveAttribute(
      "src",
      "blob:protected-avatar-2",
    );
  });

  it("also fences a runtime-only change with unchanged admission", async () => {
    const pending = deferred<Response>();
    fetchMock
      .mockResolvedValueOnce(response())
      .mockReturnValueOnce(pending.promise);
    const onCommit = vi.fn();
    const view = render(<Avatar onCommit={onCommit} />);
    await screen.findByRole("img");
    onCommit.mockClear();
    authService.invalidateRuntime();
    view.rerender(<Avatar onCommit={onCommit} />);
    expect(onCommit.mock.calls[0]).toEqual([null]);
    expect(revokeUrl).toHaveBeenCalledExactlyOnceWith(
      "blob:protected-avatar-1",
    );
    await act(async () => {
      pending.resolve(response());
    });
    expect(screen.getByRole("img")).toHaveAttribute(
      "src",
      "blob:protected-avatar-2",
    );
  });

  it("cannot borrow the next runtime while transport headers are pending", async () => {
    const headers = deferred<HeadersInit>();
    const provider = vi.fn().mockReturnValue(headers.promise);
    authService.setRequestHeadersProvider(provider);
    fetchMock.mockResolvedValue(response());
    render(<Avatar />);
    await waitFor(() => expect(provider).toHaveBeenCalledOnce());
    await act(async () => {
      activate(null);
    });
    await act(async () => {
      headers.resolve({});
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(createUrl).not.toHaveBeenCalled();
  });

  it("aborts on unmount and cancels even a response whose headers arrive later", async () => {
    const pending = deferred<Response>();
    fetchMock.mockReturnValue(pending.promise);
    const view = render(<Avatar />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
    view.unmount();
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    const late = response();
    const cancel = vi.spyOn(late.body!, "cancel");
    await act(async () => {
      pending.resolve(late);
    });
    expect(cancel).toHaveBeenCalledOnce();
    expect(createUrl).not.toHaveBeenCalled();
  });

  it("aborts a pending body on unmount without publishing its late completion", async () => {
    const old = lateBody();
    fetchMock.mockResolvedValue(old.response);
    const view = render(<Avatar />);
    await waitFor(() => expect(old.reader.read).toHaveBeenCalledOnce());
    view.unmount();
    expect(old.reader.cancel).toHaveBeenCalled();
    await act(async () => {
      old.body.resolve({ done: false, value: new Uint8Array([1]) });
    });
    expect(createUrl).not.toHaveBeenCalled();
  });

  it("bounds the whole operation, including a stalled body", async () => {
    vi.useFakeTimers();
    const old = lateBody();
    fetchMock.mockResolvedValue(old.response);
    render(<Avatar />);
    await act(async () => {});
    expect(old.reader.read).toHaveBeenCalledOnce();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(8_000);
    });
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(old.reader.cancel).toHaveBeenCalled();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    await act(async () => {
      old.body.resolve({ done: false, value: new Uint8Array([1]) });
    });
    expect(createUrl).not.toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("gives StrictMode's committed replacement its own owner without sending the retired request", async () => {
    const acquire = vi.spyOn(avatarApi, "fetchProtectedAvatar");
    try {
      const pending = deferred<Response>();
      fetchMock.mockReturnValue(pending.promise);
      const view = render(
        <StrictMode>
          <Avatar />
        </StrictMode>,
      );
      await waitFor(() => expect(acquire).toHaveBeenCalledTimes(2));
      const retiredSignal = acquire.mock.calls[0][1]?.signal;
      const committedSignal = acquire.mock.calls[1][1]?.signal;
      expect(retiredSignal?.aborted).toBe(true);
      expect(committedSignal?.aborted).toBe(false);
      expect(committedSignal).not.toBe(retiredSignal);
      // Auth preflight rejects the retired owner before touching the network.
      await waitFor(() => expect(fetchMock).toHaveBeenCalledOnce());
      expect(fetchMock.mock.calls[0][1]?.signal).toBe(committedSignal);
      await act(async () => {
        pending.resolve(response());
      });
      expect(screen.getByRole("img")).toHaveAttribute(
        "src",
        "blob:protected-avatar-1",
      );
      expect(createUrl).toHaveBeenCalledOnce();
      view.unmount();
      expect(revokeUrl).not.toHaveBeenCalled();
      cache.setScope(null);
      expect(revokeUrl).toHaveBeenCalledExactlyOnceWith(
        "blob:protected-avatar-1",
      );
    } finally {
      acquire.mockRestore();
    }
  });

  it("does not start or retire resources from an abandoned suspended render", async () => {
    fetchMock.mockResolvedValue(response());
    const view = render(
      <Suspense fallback="Pending">
        <Avatar />
      </Suspense>,
    );
    await screen.findByRole("img");
    act(() => {
      startTransition(() =>
        view.rerender(
          <Suspense fallback="Pending">
            <Avatar path={B} suspended />
          </Suspense>,
        ),
      );
    });
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(revokeUrl).not.toHaveBeenCalled();
    expect(screen.getByRole("img")).toHaveAttribute(
      "src",
      "blob:protected-avatar-1",
    );
  });
});

describe("protected avatar response validation", () => {
  it.each([
    ["PNG MIME", () => response(undefined, { "Content-Type": "image/png" })],
    [
      "SVG MIME",
      () => response(undefined, { "Content-Type": "image/svg+xml" }),
    ],
    ["missing MIME", () => new Response(new Uint8Array([1]))],
    [
      "oversize header",
      () => response(undefined, { "Content-Length": String(MAX_BYTES + 1) }),
    ],
    ["negative header", () => response(undefined, { "Content-Length": "-1" })],
    [
      "invalid header",
      () => response(undefined, { "Content-Length": "4oops" }),
    ],
    ["zero header", () => response(undefined, { "Content-Length": "0" })],
    ["short body", () => response(undefined, { "Content-Length": "5" })],
    ["long body", () => response(undefined, { "Content-Length": "3" })],
    [
      "oversize body without header",
      () => response(new Uint8Array(MAX_BYTES + 1)),
    ],
    ["empty body", () => response(new Uint8Array())],
    [
      "missing body",
      () => new Response(null, { headers: { "Content-Type": "image/webp" } }),
    ],
    ["old key", () => new Response(null, { status: 404 })],
    ["unconverted avatar", () => new Response(null, { status: 409 })],
    ["denied avatar", () => new Response(null, { status: 403 })],
    [
      "redirect",
      () => {
        const result = response();
        Object.defineProperty(result, "redirected", { value: true });
        return result;
      },
    ],
  ] as const)("keeps initials for %s", async (_name, makeResponse) => {
    fetchMock.mockResolvedValue(makeResponse());
    render(<Avatar />);
    await act(async () => {});
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(createUrl).not.toHaveBeenCalled();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
    expect(screen.getByText("AL")).toBeInTheDocument();
  });

  it("accepts exactly 2 MiB but cancels a chunked body that exceeds the cap", async () => {
    fetchMock.mockResolvedValueOnce(
      response(new Uint8Array(MAX_BYTES), {
        "Content-Length": String(MAX_BYTES),
      }),
    );
    const view = render(<Avatar />);
    await screen.findByRole("img");
    expect(createUrl.mock.calls[0][0].size).toBe(MAX_BYTES);
    const cancel = vi.fn();
    let chunk = 0;
    fetchMock.mockResolvedValueOnce(
      new Response(
        new ReadableStream({
          pull(controller) {
            controller.enqueue(new Uint8Array(chunk++ === 0 ? MAX_BYTES : 1));
          },
          cancel,
        }),
        { headers: { "Content-Type": "image/webp" } },
      ),
    );
    view.rerender(<Avatar path={B} />);
    await waitFor(() => expect(cancel).toHaveBeenCalledOnce());
    expect(createUrl).toHaveBeenCalledOnce();
    expect(screen.queryByRole("img")).not.toBeInTheDocument();
  });
});
