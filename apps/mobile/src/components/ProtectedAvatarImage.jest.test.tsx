import React from "react";
import { act, render, screen } from "@testing-library/react-native";
import { AppState, Text, View, type AppStateStatus } from "react-native";
import { Skia, type SkImage } from "@shopify/react-native-skia";
import { fetch as nativeFetch } from "expo/fetch";
import { authService } from "@lumoralingo/api";
import { Freeze } from "react-freeze";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import * as navHelpers from "../utils/navHelpers";
import { ProtectedAvatarImage } from "./ProtectedAvatarImage";

let mockCache: ClientReadCache;
let mockEpoch = 0;
const mockTokenListeners = new Set<(token: string | null) => void>();
jest.mock("../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
jest.mock("expo/fetch", () => ({ fetch: jest.fn() }));
jest.mock("@shopify/react-native-skia", () => ({
  Canvas: "SkiaCanvas",
  Image: "SkiaImage",
  Skia: {
    Data: { fromBytes: jest.fn((bytes) => bytes) },
    Image: { MakeImageFromEncoded: jest.fn() },
  },
}));
jest.mock("@lumoralingo/api", () => ({
  runWithRequestDeadline: jest.requireActual(
    "../../../../packages/api/src/requestDeadline",
  ).runWithRequestDeadline,
  authService: {
    getBaseUrl: () => "https://backend.test",
    getAccessToken: jest.fn(),
    isTokenExpired: jest.fn(),
    refreshAccessToken: jest.fn(),
    captureRuntimeGuard: () => {
      const epoch = mockEpoch;
      return () => epoch === mockEpoch;
    },
    subscribeAccessToken: (listener: (token: string | null) => void) => {
      mockTokenListeners.add(listener);
      return () => mockTokenListeners.delete(listener);
    },
  },
}));

const path = "/api/auth/avatars/1d4bf992-a10a-4564-970a-f32ef023b13a";
const otherPath = "/api/auth/avatars/2d4bf992-a10a-4564-970a-f32ef023b13a";
const tokenRead = jest.mocked(authService.getAccessToken);
const expiryRead = jest.mocked(authService.isTokenExpired);
const refresh = jest.mocked(authService.refreshAccessToken);
const fetchImage = jest.mocked(nativeFetch);
const decode = jest.mocked(Skia.Image.MakeImageFromEncoded);
let appListeners: Set<(state: AppStateStatus) => void>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
function response({
  status = 200,
  type = "image/webp",
  length = "3",
  bytes = new Uint8Array([1, 2, 3]),
  redirected = false,
} = {}) {
  let sent = false;
  const reader = {
    read: jest.fn(async () => {
      if (sent) return { done: true, value: undefined };
      sent = true;
      return { done: false, value: bytes };
    }),
    cancel: jest.fn().mockResolvedValue(undefined),
    releaseLock: jest.fn(),
  };
  return {
    status,
    redirected,
    headers: new Headers({ "content-type": type, "content-length": length }),
    body: {
      getReader: () => reader,
      cancel: jest.fn().mockResolvedValue(undefined),
    },
  } as unknown as Awaited<ReturnType<typeof nativeFetch>>;
}
function tree(url: string | null = path, testID = "avatar") {
  return (
    <ProtectedAvatarImage
      avatarUrl={url}
      size={48}
      fallback={<Text>R</Text>}
      testID={testID}
    />
  );
}
function image() {
  return screen.getByTestId("avatar");
}
function pixels(testID = "avatar") {
  return screen.getByTestId(testID).findByType("SkiaImage" as never).props
    .image;
}
function notify(token: string | null) {
  for (const listener of mockTokenListeners) listener(token);
}
function appState(state: AppStateStatus) {
  Object.defineProperty(AppState, "currentState", {
    configurable: true,
    value: state,
  });
  for (const listener of appListeners) listener(state);
}
function switchAccount(scope: string | null) {
  mockEpoch += 1;
  mockCache.setScope(scope);
}

beforeEach(() => {
  jest.clearAllMocks();
  mockEpoch = 0;
  mockTokenListeners.clear();
  mockCache = new ClientReadCache(createMemoryCacheStorage());
  mockCache.setScope("account-a");
  tokenRead.mockReset().mockResolvedValue("stored-token");
  expiryRead.mockReset().mockResolvedValue(false);
  refresh.mockReset().mockResolvedValue(undefined);
  fetchImage.mockReset().mockImplementation(async () => response());
  decode.mockReset().mockImplementation(
    () =>
      ({
        width: () => 512,
        height: () => 512,
        dispose: jest.fn(),
      }) as unknown as SkImage,
  );
  appListeners = new Set();
  appState("active");
  jest
    .spyOn(AppState, "addEventListener")
    .mockImplementation((event, listener) => {
      if (event === "change") appListeners.add(listener);
      return { remove: () => appListeners.delete(listener) };
    });
  jest.spyOn(navHelpers, "resolveAssetUrl");
});
afterEach(() => {
  act(() => mockCache.dispose());
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it("waits for admission and reads private bytes with a live bearer and no persistence", async () => {
  mockCache.setScope(null);
  const cacheRead = jest.spyOn(mockCache, "read");
  render(tree());
  await act(async () => {});
  expect(screen.getByText("R")).toBeTruthy();
  expect(tokenRead).not.toHaveBeenCalled();
  expect(navHelpers.resolveAssetUrl).not.toHaveBeenCalled();

  await act(async () => switchAccount("account-a"));
  expect(image()).toBeTruthy();
  expect(fetchImage).toHaveBeenCalledWith(
    `https://backend.test${path}`,
    expect.objectContaining({
      headers: {
        Authorization: "Bearer stored-token",
        Accept: "image/webp",
        "Cache-Control": "no-store",
      },
      credentials: "omit",
      redirect: "error",
    }),
  );
  expect(cacheRead).not.toHaveBeenCalled();
  expect(Skia.Data.fromBytes).toHaveBeenCalledWith(new Uint8Array([1, 2, 3]));
});

it("keeps initials until it has decoded native pixels", async () => {
  const download = deferred<Awaited<ReturnType<typeof nativeFetch>>>();
  fetchImage.mockReturnValueOnce(download.promise);
  render(tree());
  await act(async () => {});
  expect(screen.getByText("R")).toBeTruthy();
  expect(screen.queryByTestId("avatar")).toBeNull();
  expect(decode).not.toHaveBeenCalled();

  await act(async () => download.resolve(response()));
  expect(image()).toBeTruthy();
  expect(screen.queryByText("R")).toBeNull();
});

it("reopens Settings with the current avatar instead of restarting at initials", async () => {
  const content = (settingsOpen: boolean) => (
    <View>{settingsOpen ? tree() : <Text>Home</Text>}</View>
  );
  const view = render(content(true));
  await act(async () => {});
  const displayed = pixels();

  view.rerender(content(false));
  const waiting = deferred<string>();
  tokenRead.mockReturnValueOnce(waiting.promise);
  view.rerender(content(true));

  // This is a real unmount, not a retained page. Its first render must reuse
  // actual native pixels, including while credential validation is pending.
  expect(screen.queryByText("R")).toBeNull();
  expect(pixels()).toBe(displayed);
  await act(async () => waiting.resolve("stored-token"));
  expect(screen.queryByText("R")).toBeNull();
  expect(fetchImage).toHaveBeenCalledTimes(1);
  expect(decode).toHaveBeenCalledTimes(1);
});

it("shares pending work and decoded pixels between Settings and account detail", async () => {
  const waiting = deferred<Awaited<ReturnType<typeof nativeFetch>>>();
  fetchImage.mockReturnValueOnce(waiting.promise);
  const view = render(
    <View>
      {tree()}
      {tree(path, "detail-avatar")}
    </View>,
  );
  await act(async () => {});
  expect(fetchImage).toHaveBeenCalledTimes(1);
  await act(async () => waiting.resolve(response()));
  expect(pixels()).toBe(pixels("detail-avatar"));

  view.rerender(
    <View>
      {tree(null, "empty")}
      {tree(path, "detail-avatar")}
    </View>,
  );
  // An explicit path withdrawal revokes the previous shared image.
  expect(screen.queryByTestId("detail-avatar")).toBeNull();
});

it("keeps displayed pixels while a same-account token is renewed", async () => {
  render(tree());
  await act(async () => {});
  const displayed = pixels();
  const waiting = deferred<string>();
  tokenRead.mockReturnValueOnce(waiting.promise);
  act(() => notify("untrusted-notification-token"));
  expect(pixels()).toBe(displayed);
  await act(async () => waiting.resolve("renewed-token"));
  expect(pixels()).toBe(displayed);
  expect(fetchImage).toHaveBeenCalledTimes(1);
});

it("withdraws completed pixels when credential revalidation fails", async () => {
  render(tree());
  await act(async () => {});
  tokenRead.mockResolvedValue(null);
  await act(async () => notify(null));
  expect(screen.queryByTestId("avatar")).toBeNull();
  expect(screen.getByText("R")).toBeTruthy();
});

it("keeps the avatar when a retained Settings tab freezes and resumes", async () => {
  const content = (freeze: boolean) => (
    <Freeze freeze={freeze}>{tree()}</Freeze>
  );
  const view = render(content(false));
  await act(async () => {});
  const displayed = pixels();
  const reads = tokenRead.mock.calls.length;
  view.rerender(content(true));
  view.rerender(content(false));
  expect(pixels()).toBe(displayed);
  await act(async () => {});
  expect(tokenRead).toHaveBeenCalledTimes(reads);
});

it.each([
  null,
  "",
  `https://backend.test${path}`,
  `https://external.test${path}`,
  `//external.test${path}`,
  "data:image/webp;base64,abc",
  "file:///private/avatar.webp",
  `${path}?access_token=secret`,
  `${path}?v=1`,
  `${path}#fragment`,
  `${path}/`,
  `${path}\n`,
  ` ${path}`,
  path.toUpperCase(),
  path.replace("avatars/", "avatars/%31"),
  "/api/auth/avatars/../avatar.webp",
  "/uploads/avatars/old.png",
])(
  "rejects noncanonical avatar input %p before resolving or reading tokens",
  async (url) => {
    render(tree(url));
    await act(async () => {});
    expect(screen.getByText("R")).toBeTruthy();
    expect(tokenRead).not.toHaveBeenCalled();
    expect(navHelpers.resolveAssetUrl).not.toHaveBeenCalled();
    expect(fetchImage).not.toHaveBeenCalled();
  },
);

it("re-reads notifications and fences older reads instead of trusting payloads", async () => {
  const old = deferred<string>();
  tokenRead.mockReturnValueOnce(old.promise);
  render(tree());
  await act(async () => {
    tokenRead.mockResolvedValue("new-stored-token");
    notify("untrusted-notification-token");
    old.resolve("obsolete-token");
  });
  expect(fetchImage.mock.calls[0]?.[1]?.headers).toEqual({
    Authorization: "Bearer new-stored-token",
    Accept: "image/webp",
    "Cache-Control": "no-store",
  });
  expect(expiryRead).toHaveBeenCalledTimes(1);
});

it.each(["admission", "runtime", "disposal"])(
  "revokes completed pixels on %s retirement, including after unmount",
  async (reason) => {
    const content = (open: boolean) => <View>{open ? tree() : null}</View>;
    const view = render(content(true));
    await act(async () => {});
    view.rerender(content(false));
    const oldNotification = [...mockTokenListeners][0];
    await act(async () => {
      if (reason === "admission") switchAccount(null);
      if (reason === "runtime") {
        mockEpoch += 1;
        notify("new-runtime-token");
      }
      if (reason === "disposal") mockCache.dispose();
    });
    expect(mockTokenListeners.size).toBe(0);
    expect(appListeners.size).toBe(0);
    const reads = tokenRead.mock.calls.length;
    await act(async () => oldNotification("foreign"));
    expect(tokenRead).toHaveBeenCalledTimes(reads);
    expect(refresh).not.toHaveBeenCalled();
  },
);

it("rejects a pending A-to-B-to-A download even when transitions batch", async () => {
  const old = deferred<Awaited<ReturnType<typeof nativeFetch>>>();
  fetchImage.mockReturnValueOnce(old.promise);
  render(tree());
  await act(async () => {});
  const signal = fetchImage.mock.calls[0]?.[1]?.signal;
  await act(async () => {
    switchAccount("account-b");
    switchAccount("account-a");
    tokenRead.mockResolvedValue("returned-a-token");
    old.resolve(response());
  });
  expect(signal?.aborted).toBe(true);
  expect(decode).toHaveBeenCalledTimes(1);
  expect(fetchImage.mock.calls[1]?.[1]?.headers).toEqual({
    Authorization: "Bearer returned-a-token",
    Accept: "image/webp",
    "Cache-Control": "no-store",
  });
});

it("does not reuse completed pixels after an account A-to-B-to-A round trip", async () => {
  render(tree());
  await act(async () => {});
  const displayed = pixels();
  const waiting = deferred<string>();
  tokenRead.mockReturnValueOnce(waiting.promise);
  act(() => {
    switchAccount("account-b");
    switchAccount("account-a");
  });
  expect(screen.getByText("R")).toBeTruthy();
  await act(async () => waiting.resolve("returned-a-token"));
  expect(pixels()).not.toBe(displayed);
});

it("does not refresh with a new runtime after an old expiry check", async () => {
  const expired = deferred<boolean>();
  expiryRead.mockReturnValueOnce(expired.promise);
  render(tree());
  await act(async () => {});
  await act(async () => {
    mockEpoch += 1;
    expired.resolve(true);
  });
  expect(refresh).not.toHaveBeenCalled();
  expect(tokenRead).toHaveBeenCalledTimes(1);
  expect(fetchImage).not.toHaveBeenCalled();
});

it("does not read a new account's token after an old refresh retires", async () => {
  const renewal = deferred<void>();
  expiryRead.mockResolvedValue(true);
  refresh.mockReturnValueOnce(renewal.promise);
  render(tree());
  await act(async () => {});
  await act(async () => {
    mockEpoch += 1;
    renewal.resolve();
  });
  expect(tokenRead).toHaveBeenCalledTimes(1);
  expect(fetchImage).not.toHaveBeenCalled();
});

it("revokes replaced pixels and cannot publish an old path's late download", async () => {
  const view = render(tree());
  await act(async () => {});
  const displayed = pixels();
  const waiting = deferred<Awaited<ReturnType<typeof nativeFetch>>>();
  fetchImage.mockReturnValueOnce(waiting.promise);
  view.rerender(tree(otherPath));
  expect(screen.getByText("R")).toBeTruthy();
  await act(async () => {});
  view.rerender(tree());
  await act(async () => waiting.resolve(response()));
  expect(pixels()).not.toBe(displayed);
  expect(decode).toHaveBeenCalledTimes(2);
  expect(fetchImage).toHaveBeenLastCalledWith(
    `https://backend.test${path}`,
    expect.anything(),
  );
});

it("aborts pending work when its last consumer leaves and starts fresh on reentry", async () => {
  const waiting = deferred<Awaited<ReturnType<typeof nativeFetch>>>();
  fetchImage.mockReturnValueOnce(waiting.promise);
  const content = (open: boolean) => <View>{open ? tree() : null}</View>;
  const view = render(content(true));
  await act(async () => {});
  const signal = fetchImage.mock.calls[0]?.[1]?.signal;
  view.rerender(content(false));
  expect(signal?.aborted).toBe(true);
  expect(mockTokenListeners.size).toBe(0);
  view.rerender(content(true));
  await act(async () => waiting.resolve(response()));
  expect(image()).toBeTruthy();
  expect(decode).toHaveBeenCalledTimes(1);
  expect(fetchImage).toHaveBeenCalledTimes(2);
});

it("withdraws on background and decodes fresh pixels on foreground", async () => {
  render(tree());
  await act(async () => {});
  const displayed = pixels();
  act(() => appState("background"));
  expect(screen.queryByTestId("avatar")).toBeNull();
  const reads = tokenRead.mock.calls.length;
  await act(async () => notify("ignored-while-background"));
  expect(tokenRead).toHaveBeenCalledTimes(reads);
  await act(async () => {
    tokenRead.mockResolvedValue("foreground-token");
    appState("active");
  });
  expect(pixels()).not.toBe(displayed);
  expect(fetchImage.mock.calls[1]?.[1]?.headers).toEqual({
    Authorization: "Bearer foreground-token",
    Accept: "image/webp",
    "Cache-Control": "no-store",
  });
});

it("restores the retained avatar across repeated expired-token resumes", async () => {
  render(tree());
  await act(async () => {});
  for (const [index, token] of [
    "first-resume-token",
    "second-resume-token",
  ].entries()) {
    act(() => appState("background"));
    expiryRead.mockResolvedValueOnce(true);
    refresh.mockImplementation(async () => {
      tokenRead.mockResolvedValue(token);
      notify(token);
    });
    await act(async () => appState("active"));
    expect(refresh).toHaveBeenCalledTimes(index + 1);
    expect(screen.queryByText("R")).toBeNull();
    expect(fetchImage.mock.calls[index + 1]?.[1]?.headers).toEqual({
      Authorization: `Bearer ${token}`,
      Accept: "image/webp",
      "Cache-Control": "no-store",
    });
  }
});

it.each(["background", "unmount"])(
  "fences every late token operation on %s",
  async (retirement) => {
    const expired = deferred<boolean>();
    expiryRead.mockReturnValueOnce(expired.promise);
    const view = render(tree());
    await act(async () => {});
    if (retirement === "unmount") view.unmount();
    else act(() => appState("background"));
    await act(async () => expired.resolve(true));
    expect(refresh).not.toHaveBeenCalled();
    expect(tokenRead).toHaveBeenCalledTimes(1);
  },
);

it("renews once for HTTP 401, with a fresh bearer, and resets the budget next foreground", async () => {
  fetchImage.mockImplementation(async () => response({ status: 401 }));
  refresh.mockImplementation(async () => {
    tokenRead.mockResolvedValue("renewed-token");
    notify("renewed-token");
  });
  render(tree());
  await act(async () => {});
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(fetchImage).toHaveBeenCalledTimes(2);
  expect(fetchImage.mock.calls[1]?.[1]?.headers).toEqual({
    Authorization: "Bearer renewed-token",
    Accept: "image/webp",
    "Cache-Control": "no-store",
  });
  expect(screen.getByText("R")).toBeTruthy();
  const reads = tokenRead.mock.calls.length;
  await act(async () => notify("again"));
  expect(tokenRead).toHaveBeenCalledTimes(reads);
  await act(async () => {
    appState("background");
    appState("active");
  });
  expect(refresh).toHaveBeenCalledTimes(2);
  expect(fetchImage).toHaveBeenCalledTimes(4);
});

it("counts proactive renewal in the same retry budget", async () => {
  expiryRead.mockResolvedValueOnce(true);
  fetchImage.mockResolvedValueOnce(response({ status: 401 }));
  render(tree());
  await act(async () => {});
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(fetchImage).toHaveBeenCalledTimes(1);
  expect(screen.getByText("R")).toBeTruthy();
});

it.each(["missing", "read", "refresh"])(
  "uses initials on %s authentication failure",
  async (failure) => {
    if (failure === "missing") tokenRead.mockResolvedValue(null);
    if (failure === "read")
      tokenRead.mockRejectedValue(new Error("secret/path"));
    if (failure === "refresh") {
      expiryRead.mockResolvedValue(true);
      refresh.mockRejectedValue(new Error("secret/path"));
    }
    render(tree());
    await act(async () => {});
    expect(screen.getByText("R")).toBeTruthy();
    expect(fetchImage).not.toHaveBeenCalled();
    expect(screen.queryByText(/secret/)).toBeNull();
  },
);

it.each([
  { status: 403 },
  { redirected: true },
  { type: "text/html" },
  { length: "2097153" },
  { length: "2" },
  { length: "0", bytes: new Uint8Array() },
  { length: "2097152", bytes: new Uint8Array(2097153) },
])("rejects invalid avatar responses %p before decoding", async (options) => {
  fetchImage.mockResolvedValueOnce(response(options));
  render(tree());
  await act(async () => {});
  expect(screen.getByText("R")).toBeTruthy();
  expect(decode).not.toHaveBeenCalled();
  expect(refresh).not.toHaveBeenCalled();
});

it("rejects undecodable image bytes without renewing credentials", async () => {
  decode.mockReturnValueOnce(null);
  render(tree());
  await act(async () => {});
  expect(screen.getByText("R")).toBeTruthy();
  expect(refresh).not.toHaveBeenCalled();
});

it("bounds a stalled download and ignores its late completion", async () => {
  jest.useFakeTimers();
  const waiting = deferred<Awaited<ReturnType<typeof nativeFetch>>>();
  fetchImage.mockReturnValueOnce(waiting.promise);
  render(tree());
  await act(async () => {});
  const signal = fetchImage.mock.calls[0]?.[1]?.signal;
  await act(async () => {
    jest.advanceTimersByTime(8_000);
  });
  expect(signal?.aborted).toBe(true);
  await act(async () => waiting.resolve(response()));
  expect(screen.getByText("R")).toBeTruthy();
  expect(decode).not.toHaveBeenCalled();
});
