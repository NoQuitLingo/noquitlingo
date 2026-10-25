import React from "react";
import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AppState, Text, type AppStateStatus } from "react-native";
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
jest.mock("@lumoralingo/api", () => ({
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
function tree(url: string | null = path) {
  return (
    <ProtectedAvatarImage
      avatarUrl={url}
      fallback={<Text>R</Text>}
      testID="avatar"
    />
  );
}
function image() {
  return screen.getByTestId("avatar");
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
afterEach(() => jest.restoreAllMocks());

it("waits for admission, then uses live bearer headers with no native cache", async () => {
  mockCache.setScope(null);
  const cacheRead = jest.spyOn(mockCache, "read");
  render(tree());
  await act(async () => {});
  expect(screen.getByText("R")).toBeTruthy();
  expect(tokenRead).not.toHaveBeenCalled();
  expect(navHelpers.resolveAssetUrl).not.toHaveBeenCalled();

  await act(async () => switchAccount("account-a"));
  expect(image().props.source).toEqual({
    uri: `https://backend.test${path}`,
    headers: { Authorization: "Bearer stored-token" },
  });
  expect(image().props.cachePolicy).toBe("none");
  expect(image().props.recyclingKey).not.toContain("stored-token");
  expect(cacheRead).not.toHaveBeenCalled();
});

it("keeps initials visible until the native image is displayed", async () => {
  render(tree());
  await act(async () => {});

  // A URL and bearer do not mean native image pixels are ready. During an
  // outage or slow decode, replacing the initials exposes the black shell.
  expect(image()).toBeTruthy();
  expect(screen.getByText("R")).toBeTruthy();

  act(() => fireEvent(image(), "display"));
  expect(screen.queryByText("R")).toBeNull();

  await act(async () => fireEvent(image(), "error"));
  expect(screen.getByText("R")).toBeTruthy();
  expect(refresh).toHaveBeenCalledTimes(1);
  act(() => fireEvent(image(), "display"));
  expect(screen.queryByText("R")).toBeNull();
});

it("keeps a displayed avatar visible while a same-account token is renewed", async () => {
  render(tree());
  await act(async () => {});
  act(() => fireEvent(image(), "display"));
  const displayedSource = image().props.source;
  const displayedKey = image().props.recyclingKey;
  const token = deferred<string>();
  tokenRead.mockReturnValueOnce(token.promise);

  act(() => notify("renewed-token"));
  expect(screen.queryByText("R") === null).toBe(true);
  expect(image().props.source).toBe(displayedSource);

  await act(async () => token.resolve("renewed-token"));
  expect(screen.queryByText("R")).toBeNull();
  expect(image().props.recyclingKey).toBe(displayedKey);
});

it("still withdraws a displayed avatar when credential revalidation fails", async () => {
  render(tree());
  await act(async () => {});
  act(() => fireEvent(image(), "display"));

  tokenRead.mockResolvedValue(null);
  await act(async () => notify(null));
  expect(screen.queryByTestId("avatar")).toBeNull();
  expect(screen.getByText("R")).toBeTruthy();
});

it("keeps the loaded avatar when a retained Settings tab freezes and resumes", async () => {
  const content = (freeze: boolean) => (
    <Freeze freeze={freeze}>{tree()}</Freeze>
  );
  const view = render(content(false));
  await act(async () => {});
  act(() => fireEvent(image(), "display"));
  const displayedSource = image().props.source;
  const reads = tokenRead.mock.calls.length;

  view.rerender(content(true));
  view.rerender(content(false));
  expect(screen.queryByText("R") === null).toBe(true);
  expect(image().props.source).toBe(displayedSource);
  await act(async () => {});
  expect(tokenRead).toHaveBeenCalledTimes(reads);
});

it("cannot let a previous image's display event hide a replacement's initials", async () => {
  const view = render(tree());
  await act(async () => {});
  const oldDisplay = image().props.onDisplay;
  act(() => fireEvent(image(), "display"));

  view.rerender(tree(otherPath));
  await act(async () => {});
  expect(screen.getByText("R")).toBeTruthy();
  act(() => oldDisplay());
  expect(screen.getByText("R")).toBeTruthy();

  act(() => fireEvent(image(), "display"));
  expect(screen.queryByText("R")).toBeNull();
});

it("cannot reuse display readiness after an account A-to-B-to-A round trip", async () => {
  render(tree());
  await act(async () => {});
  const oldDisplay = image().props.onDisplay;
  act(() => fireEvent(image(), "display"));

  await act(async () => {
    switchAccount("account-b");
    switchAccount("account-a");
  });
  expect(screen.getByText("R")).toBeTruthy();
  act(() => oldDisplay());
  expect(screen.getByText("R")).toBeTruthy();

  act(() => fireEvent(image(), "display"));
  expect(screen.queryByText("R")).toBeNull();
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
    expect(screen.queryByTestId("avatar")).toBeNull();
    expect(tokenRead).not.toHaveBeenCalled();
    expect(navHelpers.resolveAssetUrl).not.toHaveBeenCalled();
  },
);

it("re-reads notifications and fences older reads rather than trusting their payload", async () => {
  const old = deferred<string>();
  tokenRead.mockReturnValueOnce(old.promise);
  render(tree());
  await act(async () => {
    tokenRead.mockResolvedValue("new-stored-token");
    notify("untrusted-notification-token");
    old.resolve("obsolete-token");
  });
  expect(image().props.source.headers.Authorization).toBe(
    "Bearer new-stored-token",
  );
  expect(expiryRead).toHaveBeenCalledTimes(1);
});

it("withdraws immediately on admission loss and ignores retired notifications", async () => {
  render(tree());
  await act(async () => {});
  const oldNotification = [...mockTokenListeners][0];
  const oldImageError = image().props.onError;
  await act(async () => switchAccount(null));
  expect(screen.queryByTestId("avatar")).toBeNull();
  const reads = tokenRead.mock.calls.length;
  await act(async () => {
    oldNotification("foreign");
    oldImageError();
  });
  expect(tokenRead).toHaveBeenCalledTimes(reads);
  expect(refresh).not.toHaveBeenCalled();
});

it("rejects an A-to-B-to-A token read even when React batches the transitions", async () => {
  const old = deferred<string>();
  tokenRead.mockReturnValueOnce(old.promise);
  render(tree());
  await act(async () => {
    switchAccount("account-b");
    switchAccount("account-a");
    tokenRead.mockResolvedValue("returned-a-token");
    old.resolve("retired-a-token");
  });
  expect(image().props.source.headers.Authorization).toBe(
    "Bearer returned-a-token",
  );
  expect(expiryRead).toHaveBeenCalledTimes(1);
  expect(refresh).not.toHaveBeenCalled();
});

it("withdraws a displayed bearer on a runtime notification before cache admission changes", async () => {
  render(tree());
  await act(async () => {});
  expect(image()).toBeTruthy();
  const reads = tokenRead.mock.calls.length;
  await act(async () => {
    mockEpoch += 1;
    notify("another-runtime-token");
  });
  expect(screen.queryByTestId("avatar")).toBeNull();
  expect(tokenRead).toHaveBeenCalledTimes(reads);
});

it("does not ask the new runtime to refresh after an old expiry check", async () => {
  const expired = deferred<boolean>();
  expiryRead.mockReturnValueOnce(expired.promise);
  render(tree());
  await act(async () => {});
  await act(async () => {
    // Runtime guard must protect the gap before cache admission notifications.
    mockEpoch += 1;
    expired.resolve(true);
  });
  expect(refresh).not.toHaveBeenCalled();
  expect(tokenRead).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("avatar")).toBeNull();
});

it("does not read another account's token after an in-flight refresh retires", async () => {
  const renewal = deferred<void>();
  expiryRead.mockResolvedValue(true);
  refresh.mockReturnValueOnce(renewal.promise);
  render(tree());
  await act(async () => {});
  expect(refresh).toHaveBeenCalledTimes(1);
  await act(async () => {
    mockEpoch += 1;
    renewal.resolve();
  });
  expect(tokenRead).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("avatar")).toBeNull();
});

it("fences key changes and remounts rather than reusing decoded images", async () => {
  const view = render(tree());
  await act(async () => {});
  const oldKey = image().props.recyclingKey;
  const oldError = image().props.onError;
  const waiting = deferred<string>();
  tokenRead.mockReturnValueOnce(waiting.promise);
  view.rerender(tree(otherPath));
  expect(screen.queryByTestId("avatar")).toBeNull();
  await act(async () => {
    oldError();
    waiting.resolve("new-token");
  });
  expect(refresh).not.toHaveBeenCalled();
  expect(image().props.source.uri).toBe(`https://backend.test${otherPath}`);
  expect(image().props.recyclingKey).not.toBe(oldKey);
});

it("rejects a pending read when the URL changes away and back", async () => {
  const waiting = deferred<string>();
  tokenRead.mockReturnValueOnce(waiting.promise);
  const view = render(tree());
  view.rerender(tree(otherPath));
  view.rerender(tree());
  await act(async () => waiting.resolve("retired-url-token"));
  expect(image().props.source.headers.Authorization).toBe(
    "Bearer stored-token",
  );
});

it("withdraws on background and obtains a fresh owner on foreground", async () => {
  const view = render(tree());
  await act(async () => {});
  const oldKey = image().props.recyclingKey;
  const oldError = image().props.onError;
  await act(async () => appState("background"));
  expect(screen.queryByTestId("avatar")).toBeNull();
  const reads = tokenRead.mock.calls.length;
  await act(async () => {
    notify("ignored-while-background");
    oldError();
  });
  expect(tokenRead).toHaveBeenCalledTimes(reads);
  await act(async () => {
    tokenRead.mockResolvedValue("foreground-token");
    appState("active");
  });
  expect(image().props.source.headers.Authorization).toBe(
    "Bearer foreground-token",
  );
  expect(image().props.recyclingKey).not.toBe(oldKey);
  view.unmount();
  expect(mockTokenListeners.size).toBe(0);
  expect(appListeners.size).toBe(0);
});

it("restores the retained avatar across repeated expired-token resumes", async () => {
  render(tree());
  await act(async () => {});
  act(() => fireEvent(image(), "display"));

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
    expect(image().props.source.headers.Authorization).toBe(`Bearer ${token}`);
    act(() => fireEvent(image(), "display"));
    expect(screen.queryByText("R")).toBeNull();
  }
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("cannot revive a pre-background load after returning to the foreground", async () => {
  const expired = deferred<boolean>();
  expiryRead.mockReturnValueOnce(expired.promise);
  render(tree());
  await act(async () => {});
  await act(async () => {
    appState("background");
    appState("active");
    expired.resolve(true);
  });
  expect(refresh).not.toHaveBeenCalled();
  expect(image().props.source.headers.Authorization).toBe(
    "Bearer stored-token",
  );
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

it("bounds native-failure renewal per foreground visit without unauthenticated retries", async () => {
  refresh.mockImplementation(async () => {
    tokenRead.mockResolvedValue("renewed-token");
    notify("renewed-token");
  });
  render(tree());
  await act(async () => {});
  const firstKey = image().props.recyclingKey;
  await act(async () => fireEvent(image(), "error", { error: "HTTP 401" }));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(image().props.source.headers.Authorization).toBe(
    "Bearer renewed-token",
  );
  expect(image().props.recyclingKey).not.toBe(firstKey);
  await act(async () =>
    fireEvent(image(), "error", { error: "decode failed" }),
  );
  expect(screen.getByText("R")).toBeTruthy();
  const reads = tokenRead.mock.calls.length;
  await act(async () => {
    notify("again");
    appState("active");
  });
  expect(tokenRead).toHaveBeenCalledTimes(reads);
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("avatar")).toBeNull();

  await act(async () => {
    appState("background");
    appState("active");
  });
  expect(image().props.source.headers.Authorization).toBe(
    "Bearer renewed-token",
  );
  await act(async () => fireEvent(image(), "error"));
  expect(refresh).toHaveBeenCalledTimes(2);
  await act(async () => fireEvent(image(), "error"));
  expect(screen.queryByTestId("avatar")).toBeNull();
  expect(refresh).toHaveBeenCalledTimes(2);
});

it("counts proactive renewal in the same bounded retry budget", async () => {
  expiryRead.mockResolvedValueOnce(true);
  refresh.mockImplementation(async () => {
    tokenRead.mockResolvedValue("fresh-token");
  });
  render(tree());
  await act(async () => {});
  expect(image().props.source.headers.Authorization).toBe("Bearer fresh-token");
  await act(async () => fireEvent(image(), "error"));
  expect(refresh).toHaveBeenCalledTimes(1);
  expect(screen.queryByTestId("avatar")).toBeNull();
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
    expect(screen.queryByTestId("avatar")).toBeNull();
    expect(screen.queryByText(/secret/)).toBeNull();
  },
);
