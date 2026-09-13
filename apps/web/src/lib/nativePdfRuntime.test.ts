// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  wrapPdfReaderMessage,
  type PdfReaderSession,
} from "@lumoralingo/shared";

const cache = vi.hoisted(() => ({ setScope: vi.fn() }));
vi.mock("./webClientCache", () => ({ getWebClientCache: () => cache }));
const session = (): PdfReaderSession => ({
  version: 1,
  id: "native-test-session-0001",
  scope: '["https://native.test/deployment","account-a"]',
  sourceId: "pdf:book:0",
  baseUrl: "https://native.test/deployment",
  displayUntil: Date.now() + 60_000,
});

beforeEach(() => {
  vi.resetModules();
  cache.setScope.mockClear();
  window.history.replaceState({}, "", "/mobile-pdf/book");
  window.ReactNativeWebView = { postMessage: vi.fn() };
  window.__lumoraNativePdfBootstrap = {
    session: session(),
    accessToken: "native-token",
  };
  localStorage.clear();
});
afterEach(() => {
  window.dispatchEvent(new Event("pagehide"));
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  delete window.ReactNativeWebView;
  delete window.__lumoraNativePdfBootstrap;
});

describe("native PDF runtime", () => {
  it("forwards only successful, current-scope PDF mutations without request bodies or credentials", async () => {
    const runtime = await import("./nativePdfRuntime");
    const { authService, publishApiMutation } =
      await import("@lumoralingo/api");
    runtime.initializeNativePdfRuntime();
    const post = vi.mocked(window.ReactNativeWebView!.postMessage);
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    await authService.authFetch("/api/content/progress", {
      method: "PUT",
      body: JSON.stringify({ private: "not forwarded" }),
    });
    expect(post).toHaveBeenCalledTimes(1);
    expect(JSON.parse(post.mock.calls[0][0]).message).toEqual({
      type: "PDF_CONTENT_CHANGED",
      sourceId: "pdf:book:0",
      operation: "progress",
    });
    fetch.mockResolvedValueOnce(new Response(null, { status: 503 }));
    await authService.authFetch("/api/content/progress", { method: "PUT" });
    publishApiMutation("other-account", "PUT", "/api/content/progress");
    await authService.authFetch("/api/settings/preferences", { method: "PUT" });
    expect(post).toHaveBeenCalledTimes(1);
    await authService.authFetch("/api/content/ocr/jobs/7", { method: "POST" });
    expect(post).toHaveBeenCalledTimes(1);
    await authService.authFetch("/api/content/ocr/scan", { method: "POST" });
    expect(JSON.parse(post.mock.calls[1][0]).message).toEqual({
      type: "PDF_CONTENT_CHANGED",
      sourceId: "pdf:book:0",
      operation: "ocr",
    });
    await authService.authFetch("/api/content/ocr/jobs", { method: "POST" });
    expect(JSON.parse(post.mock.calls[2][0]).message).toEqual({
      type: "PDF_CONTENT_CHANGED",
      sourceId: "pdf:book:0",
      operation: "ocr",
    });
    await authService.authFetch("/api/content/progress/sync", {
      method: "POST",
    });
    expect(JSON.parse(post.mock.calls[3][0]).message.operation).toBe(
      "progress",
    );
    window.dispatchEvent(new Event("pagehide"));
    publishApiMutation(session().scope, "PUT", "/api/content/progress");
    expect(post).toHaveBeenCalledTimes(4);
  });
  it("admits the native scope without HTTP and never overwrites browser accounts or credentials", async () => {
    localStorage.setItem(
      "auth_account_registry_v1",
      "retained-account-registry",
    );
    localStorage.setItem("access_token", "unrelated-browser-token");
    localStorage.setItem("refresh_token", "unrelated-browser-refresh");
    localStorage.setItem("token_expiry", "123");
    localStorage.setItem(
      "lumoralingo:desktop-local-profile-id",
      "unrelated-profile",
    );
    const before = { ...localStorage };
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    const runtime = await import("./nativePdfRuntime");
    const { authService } = await import("@lumoralingo/api");
    expect(runtime.initializeNativePdfRuntime()).toBe("native");
    expect(cache.setScope).toHaveBeenCalledWith(session().scope);
    expect(authService.getSessionScope()).toBe(session().scope);
    expect(fetch).not.toHaveBeenCalled();
    expect(window.__lumoraNativePdfBootstrap).toBeUndefined();
    expect(await authService.getAccessToken()).toBe("native-token");
    expect(await authService.getRefreshToken()).toBeNull();
    runtime.applyNativePdfAuthToken("rotated-native-token");
    expect(await authService.getAccessToken()).toBe("rotated-native-token");
    expect({ ...localStorage }).toEqual(before);
    const { buildContentAssetUrl } = await import("../utils/mediaUrl");
    const url = buildContentAssetUrl("pdf:book:0", "document.pdf");
    expect(url).toContain("https://native.test/deployment/api/content/asset");
    expect(url).not.toContain("unrelated");
    const response = await authService.authFetch("/api/content/bundle", {
      credentials: "include",
    });
    expect(response.status).toBe(401);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].credentials).toBe("omit");
  });

  it("retires synchronously, rejects late responses and tokens, and never resolves URLs through a different browser account", async () => {
    const owner = session();
    window.__lumoraNativePdfBootstrap = {
      session: owner,
      accessToken: "native-token",
    };
    const runtime = await import("./nativePdfRuntime");
    const state = await import("./nativePdfSession");
    const { authService } = await import("@lumoralingo/api");
    runtime.initializeNativePdfRuntime();
    let resolve!: (response: Response) => void;
    const fetch = vi.fn(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    vi.stubGlobal("fetch", fetch);
    const request = authService.authFetch("/api/content/bundle");
    const result = expect(request).rejects.toMatchObject({
      name: "AuthRuntimeChangedError",
    });
    await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
    window.dispatchEvent(
      new MessageEvent("message", {
        data: wrapPdfReaderMessage(
          { ...owner, id: "old-native-session-0000" },
          { type: "RETIRE" },
        ),
      }),
    );
    expect(state.isNativePdfSessionActive()).toBe(true);
    window.dispatchEvent(
      new MessageEvent("message", {
        data: wrapPdfReaderMessage(owner, { type: "RETIRE" }),
      }),
    );
    expect(state.isNativePdfSessionActive()).toBe(false);
    expect(cache.setScope).toHaveBeenLastCalledWith(null);
    runtime.applyNativePdfAuthToken("late-token");
    expect(await authService.getAccessToken()).toBeNull();
    expect(authService.getSessionScope()).toBeNull();
    expect(state.getNativePdfSession()?.baseUrl).toBe(owner.baseUrl);
    resolve(new Response("{}"));
    await result;
  });

  it("expires the native admission at its original deadline without extending it on token refresh", async () => {
    vi.useFakeTimers();
    const runtime = await import("./nativePdfRuntime");
    const state = await import("./nativePdfSession");
    runtime.initializeNativePdfRuntime();
    await vi.advanceTimersByTimeAsync(59_000);
    runtime.applyNativePdfAuthToken("refreshed");
    expect(state.isNativePdfSessionActive()).toBe(true);
    await vi.advanceTimersByTimeAsync(1_001);
    expect(state.isNativePdfSessionActive()).toBe(false);
    expect(cache.setScope).toHaveBeenLastCalledWith(null);
  });

  it.each(["missing", "source", "backend", "expired"])(
    "fails closed for a native host with %s bootstrap data",
    async (problem) => {
      const original = session();
      window.__lumoraNativePdfBootstrap =
        problem === "missing"
          ? undefined
          : {
              session: {
                ...original,
                ...(problem === "source"
                  ? { sourceId: "pdf:other:0" }
                  : problem === "backend"
                    ? { baseUrl: "https://other.test" }
                    : { displayUntil: Date.now() - 1 }),
              },
              accessToken: "native-token",
            };
      const runtime = await import("./nativePdfRuntime");
      expect(runtime.initializeNativePdfRuntime()).toBe("invalid");
      expect(cache.setScope).not.toHaveBeenCalled();
    },
  );

  it("keeps an ordinary browser on the normal auth path even at /mobile-pdf", async () => {
    delete window.ReactNativeWebView;
    const runtime = await import("./nativePdfRuntime");
    expect(runtime.initializeNativePdfRuntime()).toBe("browser");
    expect(cache.setScope).not.toHaveBeenCalled();
  });
});
