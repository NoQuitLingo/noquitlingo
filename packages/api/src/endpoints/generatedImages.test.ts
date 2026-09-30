import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { authService } from "../auth";
import {
  canonicalGeneratedImagePath,
  fetchProtectedGeneratedImage,
} from "./generatedImages";

const path = "/api/generated-images/take%20heart?context_hash=0123456789abcdef";
const fetchMock = vi.fn<typeof fetch>();
const tokenRead = vi.fn((key: string) =>
  key === "access_token"
    ? "fresh-token"
    : key === "token_expiry"
      ? String(Date.now() + 300_000)
      : null,
);

beforeEach(() => {
  fetchMock.mockReset().mockResolvedValue(
    new Response(new Uint8Array([1]), {
      headers: { "Content-Type": "image/png" },
    }),
  );
  tokenRead.mockClear();
  authService.setStorage({ getItem: tokenRead, setItem() {}, removeItem() {} });
  authService.setBaseUrl("https://backend.test");
  authService.setSessionScope("account-a");
  authService.setTokenRefreshOwner("client");
  authService.setRequestHeadersProvider(() => ({
    "X-Local-Profile": "installed-runtime",
  }));
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it.each([
  path,
  "/api/generated-images/caf%C3%A9?context_hash=" + "a".repeat(64),
  "/api/generated-images/it%27s?context_hash=" + "0".repeat(32),
  "/api/generated-images/caf%C3%A9%20%2B%2050%25%3F?context_hash=" +
    "a".repeat(16),
  path.replace("take%20heart", "%252E%252E"),
  "/api/generated-images/word_with-hyphen.~?context_hash=" + "f".repeat(16),
])("accepts only canonical word/context locators: %s", (value) => {
  expect(canonicalGeneratedImagePath(value)).toBe(value);
});

it.each([
  undefined,
  null,
  "",
  " " + path,
  path + "\n",
  path + "#fragment",
  path + "&access_token=secret",
  path + "&context_hash=0123456789abcdef",
  path.replace("?", "/?"),
  "https://backend.test" + path,
  "https://foreign.test" + path,
  "//foreign.test" + path,
  "data:image/png;base64,abc",
  "blob:generated",
  "/uploads/image.png",
  path.replace("take%20heart", ".."),
  path.replace("take%20heart", "%2E%2E"),
  path.replace("take%20heart", "a%2Fb"),
  path.replace("take%20heart", "a%5Cb"),
  path.replace("take%20heart", "a/b"),
  path.replace("take%20heart", "%00"),
  path.replace("take%20heart", "%0A"),
  path.replace("take%20heart", "%20"),
  path.replace("take%20heart", "%FF"),
  path.replace("take%20heart", "%61"),
  path.replace("take%20heart", "caf%c3%a9"),
  path.replace("take%20heart", "take heart"),
  path.replace("take%20heart", "it's"),
  path.replace("0123456789abcdef", "0123456789abcdeF"),
  path.replace("0123456789abcdef", "0".repeat(15)),
  path.replace("0123456789abcdef", "0".repeat(65)),
  path.replace("take%20heart", "a".repeat(4096)),
])("rejects %p before any token read or authorized fetch", async (value) => {
  expect(canonicalGeneratedImagePath(value)).toBeNull();
  await expect(
    fetchProtectedGeneratedImage(value as string, {
      signal: new AbortController().signal,
    }),
  ).rejects.toThrow("Invalid generated image path");
  expect(tokenRead).not.toHaveBeenCalled();
  expect(fetchMock).not.toHaveBeenCalled();
});

it("delegates fresh headers and routing to auth without cookies, redirects or a persistent cache", async () => {
  const controller = new AbortController();
  await fetchProtectedGeneratedImage(path, { signal: controller.signal });
  const [url, options] = fetchMock.mock.calls[0];
  expect(url).toBe("https://backend.test" + path);
  expect(options).toMatchObject({
    method: "GET",
    signal: controller.signal,
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
  });
  expect(new Headers(options?.headers).get("Authorization")).toBe(
    "Bearer fresh-token",
  );
  expect(new Headers(options?.headers).get("X-Local-Profile")).toBe(
    "installed-runtime",
  );
  expect(new Headers(options?.headers).get("Accept")).toBe(
    "image/png, image/jpeg, image/webp",
  );
  expect(String(url)).not.toContain("token");
});

it("never reinterprets a literal percent sequence as a decoded URL", async () => {
  const literal = path.replace("take%20heart", "%252E%252E");
  await fetchProtectedGeneratedImage(literal, {
    signal: new AbortController().signal,
  });
  expect(fetchMock.mock.calls[0][0]).toBe("https://backend.test" + literal);
});

it("uses the shared bounded reactive refresh", async () => {
  const refresh = vi
    .spyOn(authService, "refreshAccessToken")
    .mockResolvedValue(undefined);
  fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
  await fetchProtectedGeneratedImage(path, {
    signal: new AbortController().signal,
  });
  expect(refresh).toHaveBeenCalledOnce();
  expect(fetchMock).toHaveBeenCalledTimes(2);
  expect(
    fetchMock.mock.calls.every(([, options]) => options?.redirect === "error"),
  ).toBe(true);
});

it("does not send a retired runtime's headers after an asynchronous provider returns", async () => {
  let release!: (headers: HeadersInit) => void;
  const provider = vi.fn(
    () =>
      new Promise<HeadersInit>((resolve) => {
        release = resolve;
      }),
  );
  authService.setRequestHeadersProvider(provider);
  const request = fetchProtectedGeneratedImage(path, {
    signal: new AbortController().signal,
  });
  const rejected = expect(request).rejects.toMatchObject({
    name: "AuthRuntimeChangedError",
  });
  await vi.waitFor(() => expect(provider).toHaveBeenCalledOnce());
  authService.setSessionScope("account-b");
  authService.setSessionScope("account-a");
  release({});
  await rejected;
  expect(fetchMock).not.toHaveBeenCalled();
});

it("does not authorize an already cancelled request", async () => {
  const controller = new AbortController();
  controller.abort();
  await expect(
    fetchProtectedGeneratedImage(path, { signal: controller.signal }),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(fetchMock).not.toHaveBeenCalled();
  expect(tokenRead).not.toHaveBeenCalled();
});

describe("defensive response retirement", () => {
  it.each([302, 200])(
    "cancels redirect responses returned by an adapter (%s)",
    async (status) => {
      const response = new Response(new Uint8Array([1]), { status });
      if (status === 200)
        Object.defineProperty(response, "redirected", { value: true });
      const cancel = vi.spyOn(response.body!, "cancel");
      fetchMock.mockResolvedValue(response);
      await expect(
        fetchProtectedGeneratedImage(path, {
          signal: new AbortController().signal,
        }),
      ).rejects.toThrow();
      expect(cancel).toHaveBeenCalledOnce();
      expect(fetchMock).toHaveBeenCalledOnce();
    },
  );
});
