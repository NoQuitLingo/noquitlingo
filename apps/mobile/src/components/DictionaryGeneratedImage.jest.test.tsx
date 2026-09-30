import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";
import {
  authService,
  GENERATED_IMAGE_MAX_BYTES,
  GENERATED_IMAGE_READ_DEADLINE_MS,
} from "@lumoralingo/api";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import * as navHelpers from "../utils/navHelpers";
import { DictionaryGeneratedImage } from "./DictionaryGeneratedImage";

let mockCache: ClientReadCache;
let mockEpoch = 0;
const mockTokenListeners = new Set<(token: string | null) => void>();
jest.mock("../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
jest.mock("../lib/platform-init", () => ({
  getApiBaseUrl: () => "https://backend.test",
}));
jest.mock("@lumoralingo/api", () => ({
  ...jest.requireActual("@lumoralingo/api"),
  authService: {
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

const path = "/api/generated-images/take%20heart?context_hash=0123456789abcdef";
const other = "/api/generated-images/clarity?context_hash=abcdef0123456789";
const tokenRead = jest.mocked(authService.getAccessToken);
const expiryRead = jest.mocked(authService.isTokenExpired);
const refresh = jest.mocked(authService.refreshAccessToken);
let appListeners: Set<(state: AppStateStatus) => void>;
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
function tree(url = path) {
  return (
    <DictionaryGeneratedImage
      imageUrl={url}
      altText="AI visualization for clarity"
    />
  );
}
function image() {
  return screen.getByTestId("dictionary-generated-image");
}
function notify(token: string | null) {
  for (const listener of mockTokenListeners) listener(token);
}
function switchAccount(scope: string | null) {
  mockEpoch++;
  mockCache.setScope(scope);
}
function appState(state: AppStateStatus) {
  Object.defineProperty(AppState, "currentState", {
    configurable: true,
    value: state,
  });
  for (const listener of appListeners) listener(state);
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
  jest.restoreAllMocks();
  jest.useRealTimers();
});

it("waits for admission then uses expo-image headers without caching, preserving size and accessibility", async () => {
  mockCache.setScope(null);
  const cacheRead = jest.spyOn(mockCache, "read");
  render(tree());
  await act(async () => {});
  expect(tokenRead).not.toHaveBeenCalled();
  expect(navHelpers.resolveAssetUrl).not.toHaveBeenCalled();
  await act(async () => switchAccount("account-a"));
  expect(image().props.source).toEqual({
    uri: `https://backend.test${path}`,
    headers: {
      Authorization: "Bearer stored-token",
      Accept: "image/png, image/jpeg, image/webp",
      "Cache-Control": "no-store",
    },
  });
  expect(image().props.cachePolicy).toBe("none");
  expect(image().props.contentFit).toBe("cover");
  expect(image()).toHaveStyle({ width: "100%", height: 180, borderRadius: 8 });
  expect(image().props.recyclingKey).not.toContain("stored-token");
  expect(screen.getByLabelText("AI visualization for clarity")).toBe(image());
  expect(cacheRead).not.toHaveBeenCalled();
});

it.each([
  "",
  `https://backend.test${path}`,
  `https://external.test${path}`,
  `//external.test${path}`,
  "data:image/png;base64,abc",
  "blob:old",
  "file:///image.png",
  `${path}&access_token=secret`,
  `${path}#fragment`,
  `${path}\n`,
  path.replace("take%20heart", "%2E%2E"),
  path.replace("take%20heart", "x%2Fy"),
])("rejects %p before resolving or reading tokens", async (url) => {
  render(tree(url));
  await act(async () => {});
  expect(screen.queryByTestId("dictionary-generated-image")).toBeNull();
  expect(tokenRead).not.toHaveBeenCalled();
  expect(navHelpers.resolveAssetUrl).not.toHaveBeenCalled();
});

it.each(["resolve", "reject"])(
  "fences late A -> B -> A token %s and native callbacks",
  async (outcome) => {
    const old = deferred<string>();
    render(tree());
    await act(async () => {});
    const oldError = image().props.onError;
    const oldLoad = image().props.onLoad;
    const oldProgress = image().props.onProgress;
    const oldKey = image().props.recyclingKey;
    await act(async () => {
      tokenRead.mockReturnValueOnce(old.promise);
      notify("untrusted-token");
    });
    await act(async () => {
      switchAccount("account-b");
      switchAccount("account-a");
      tokenRead.mockResolvedValue("new-a-token");
      if (outcome === "resolve") old.resolve("retired-token");
      else old.reject(new Error("secret/path"));
      oldError();
      oldLoad();
      oldProgress({ loaded: GENERATED_IMAGE_MAX_BYTES + 1, total: 0 });
    });
    expect(image().props.source.headers.Authorization).toBe(
      "Bearer new-a-token",
    );
    expect(image().props.recyclingKey).not.toBe(oldKey);
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.queryByText(/secret/)).toBeNull();
  },
);

it("does not refresh with the next runtime after a held expiry read", async () => {
  const old = deferred<boolean>();
  expiryRead.mockReturnValueOnce(old.promise);
  render(tree());
  await act(async () => {});
  await act(async () => {
    mockEpoch++;
    old.resolve(true);
  });
  expect(refresh).not.toHaveBeenCalled();
  expect(tokenRead).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("dictionary-generated-image")).toBeNull();
});

it("withdraws immediately on admission loss and runtime token notifications", async () => {
  const view = render(tree());
  await act(async () => {});
  const oldError = image().props.onError;
  await act(async () => {
    mockEpoch++;
    notify("foreign-token");
  });
  expect(screen.queryByTestId("dictionary-generated-image")).toBeNull();
  await act(async () => switchAccount(null));
  const reads = tokenRead.mock.calls.length;
  await act(async () => oldError());
  expect(tokenRead).toHaveBeenCalledTimes(reads);
  view.unmount();
  expect(mockTokenListeners.size).toBe(0);
  expect(appListeners.size).toBe(0);
});

it("fences source changes away and back and unmount before token completion", async () => {
  const old = deferred<string>();
  tokenRead.mockReturnValueOnce(old.promise);
  const view = render(tree());
  view.rerender(tree(other));
  view.rerender(tree());
  await act(async () => old.resolve("retired-token"));
  expect(image().props.source.headers.Authorization).toBe(
    "Bearer stored-token",
  );
  const expiry = deferred<boolean>();
  expiryRead.mockReturnValueOnce(expiry.promise);
  await act(async () => notify("not-a-lease"));
  view.unmount();
  await act(async () => expiry.resolve(true));
  expect(refresh).not.toHaveBeenCalled();
});

it("drops background images and late callbacks, acquiring a fresh source on foreground", async () => {
  render(tree());
  await act(async () => {});
  const key = image().props.recyclingKey;
  const oldError = image().props.onError;
  await act(async () => appState("background"));
  expect(screen.queryByTestId("dictionary-generated-image")).toBeNull();
  const reads = tokenRead.mock.calls.length;
  await act(async () => {
    notify("ignored");
    oldError();
  });
  expect(tokenRead).toHaveBeenCalledTimes(reads);
  await act(async () => appState("active"));
  expect(image().props.recyclingKey).not.toBe(key);
});

it("renews once on native expiry and offers explicit retry after terminal failure", async () => {
  refresh.mockImplementation(async () => {
    tokenRead.mockResolvedValue("renewed-token");
    notify("renewed-token");
  });
  render(tree());
  await act(async () => {});
  await act(async () =>
    fireEvent(image(), "error", { error: "HTTP 401 secret" }),
  );
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(image().props.source.headers.Authorization).toBe(
    "Bearer renewed-token",
  );
  await act(async () =>
    fireEvent(image(), "error", { error: "decode secret" }),
  );
  expect(screen.queryByTestId("dictionary-generated-image")).toBeNull();
  const reads = tokenRead.mock.calls.length;
  await act(async () => {
    notify("again");
    appState("background");
    appState("active");
  });
  expect(tokenRead).toHaveBeenCalledTimes(reads);
  expect(screen.queryByText(/secret/)).toBeNull();
  await act(async () =>
    fireEvent.press(screen.getByRole("button", { name: "Try again" })),
  );
  expect(image().props.cachePolicy).toBe("none");
});

it("counts proactive token renewal against the same single retry budget", async () => {
  expiryRead.mockResolvedValueOnce(true);
  render(tree());
  await act(async () => {});
  await act(async () => fireEvent(image(), "error"));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("dictionary-generated-image")).toBeNull();
});

it.each(["token", "native"])(
  "bounds a stalled %s load and rejects late completion",
  async (stage) => {
    jest.useFakeTimers();
    const token = deferred<string>();
    if (stage === "token") tokenRead.mockReturnValueOnce(token.promise);
    render(tree());
    await act(async () => {});
    const oldLoad = screen.queryByTestId("dictionary-generated-image")?.props
      .onLoad;
    await act(async () => {
      jest.advanceTimersByTime(GENERATED_IMAGE_READ_DEADLINE_MS);
    });
    expect(screen.queryByTestId("dictionary-generated-image")).toBeNull();
    await act(async () => {
      token.resolve("late-token");
      oldLoad?.();
    });
    expect(screen.queryByTestId("dictionary-generated-image")).toBeNull();
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
  },
);

it("retires oversize native progress without starting token renewal", async () => {
  render(tree());
  await act(async () => {});
  await act(async () =>
    fireEvent(image(), "progress", {
      loaded: 1,
      total: GENERATED_IMAGE_MAX_BYTES + 1,
    }),
  );
  expect(screen.queryByTestId("dictionary-generated-image")).toBeNull();
  expect(refresh).not.toHaveBeenCalled();
});

it("does not expire successfully loaded artwork", async () => {
  jest.useFakeTimers();
  render(tree());
  await act(async () => {});
  await act(async () => {
    fireEvent(image(), "load");
    jest.advanceTimersByTime(GENERATED_IMAGE_READ_DEADLINE_MS * 2);
  });
  expect(image()).toBeTruthy();
});
