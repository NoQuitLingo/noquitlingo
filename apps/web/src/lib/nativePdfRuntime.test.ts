// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  wrapPdfReaderMessage,
  type PdfReaderSession,
} from "@noquitlingo/shared/pdf-reader";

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

const retainedSession = (): PdfReaderSession => ({
  ...session(),
  version: 2,
  displayUntil: null,
  admission: "retained-local",
});

beforeEach(() => {
  vi.resetModules();
  cache.setScope.mockClear();
  window.history.replaceState({}, "", "/mobile-pdf/book");
  window.ReactNativeWebView = { postMessage: vi.fn() };
  window.__noQuitLingoNativePdfBootstrap = {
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
  delete window.__noQuitLingoNativePdfBootstrap;
});

describe("native PDF runtime", () => {
  it("opens retained local access without a bearer, browser fallback, network or an expiry timer", async () => {
    vi.useFakeTimers();
    const owner = retainedSession();
    window.__noQuitLingoNativePdfBootstrap = {
      session: owner,
      accessToken: null,
    };
    localStorage.setItem("access_token", "browser-token");
    localStorage.setItem(
      "auth_account_registry_v1",
      "unrelated-browser-account",
    );
    const before = { ...localStorage };
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    const runtime = await import("./nativePdfRuntime");
    const state = await import("./nativePdfSession");
    const { authService } = await import("@noquitlingo/api");
    expect(runtime.initializeNativePdfRuntime()).toBe("native");
    expect(await authService.getAccessToken()).toBeNull();
    expect(await authService.getRefreshToken()).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(3 * 86_400_000);
    expect(state.isNativePdfSessionActive()).toBe(true);
    expect(authService.getSessionScope()).toBe(owner.scope);
    expect(cache.setScope).toHaveBeenLastCalledWith(owner.scope);
    expect(fetch).not.toHaveBeenCalled();
    expect(window.ReactNativeWebView!.postMessage).not.toHaveBeenCalled();
    await expect(
      authService.authFetch("/api/content/bundle", { credentials: "include" }),
    ).rejects.toMatchObject({ status: 503 });
    expect(fetch).not.toHaveBeenCalled();
    expect(window.ReactNativeWebView!.postMessage).not.toHaveBeenCalled();
    expect(state.isNativePdfSessionActive()).toBe(true);
    expect({ ...localStorage }).toEqual(before);
  });

  it.each(["RETIRE", "pagehide"])(
    "keeps retained local access on token loss but fully retires on %s",
    async (reason) => {
      vi.useFakeTimers();
      const owner = retainedSession();
      window.__noQuitLingoNativePdfBootstrap = {
        session: owner,
        accessToken: "native-token",
      };
      const runtime = await import("./nativePdfRuntime");
      const state = await import("./nativePdfSession");
      const { authService } = await import("@noquitlingo/api");
      runtime.initializeNativePdfRuntime();
      if (reason === "RETIRE") await authService.clearTokens("expired");
      else runtime.applyNativePdfAuthToken(null);
      expect(await authService.getAccessToken()).toBeNull();
      expect(state.isNativePdfSessionActive()).toBe(true);
      expect(authService.getSessionScope()).toBe(owner.scope);
      const fetch = vi.fn();
      vi.stubGlobal("fetch", fetch);
      await expect(
        authService.authFetch("/api/content/bundle"),
      ).rejects.toMatchObject({ status: 503 });
      expect(fetch).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(4 * 86_400_000);
      runtime.applyNativePdfAuthToken("restored-native-token");
      expect(await authService.getAccessToken()).toBe("restored-native-token");
      if (reason === "RETIRE") {
        window.dispatchEvent(
          new MessageEvent("message", {
            data: wrapPdfReaderMessage(
              { ...owner, id: "foreign-session-0001" },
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
      } else window.dispatchEvent(new Event("pagehide"));
      expect(state.isNativePdfSessionActive()).toBe(false);
      expect(await authService.getAccessToken()).toBeNull();
      expect(authService.getSessionScope()).toBeNull();
      expect(cache.setScope).toHaveBeenLastCalledWith(null);
      runtime.applyNativePdfAuthToken("late-token");
      expect(await authService.getAccessToken()).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("does not report missing credentials as renewed authority; explicit acquisition stays bounded and host-owned", async () => {
    vi.useFakeTimers();
    const owner = retainedSession();
    window.__noQuitLingoNativePdfBootstrap = {
      session: owner,
      accessToken: null,
    };
    const runtime = await import("./nativePdfRuntime");
    const state = await import("./nativePdfSession");
    const { authService } = await import("@noquitlingo/api");
    runtime.initializeNativePdfRuntime();
    const post = vi.mocked(window.ReactNativeWebView!.postMessage);
    await expect(
      runtime.refreshNativePdfAuthentication("lost-token"),
    ).rejects.toMatchObject({ status: 503 });
    expect(post).not.toHaveBeenCalled();
    const request = runtime.refreshNativePdfAuthentication();
    const failure = expect(request).rejects.toMatchObject({ status: 503 });
    expect(runtime.refreshNativePdfAuthentication()).toBe(request);
    const { requestId } = JSON.parse(post.mock.calls[0][0]).message;
    expect(JSON.parse(post.mock.calls[0][0]).version).toBe(1);
    const reply = { type: "SET_AUTH", requestId, accessToken: "new-token" };
    for (const foreign of [
      { ...owner, scope: "other" },
      { ...owner, sourceId: "pdf:other:0" },
      { ...owner, id: "foreign-session-0001" },
    ]) {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: wrapPdfReaderMessage(foreign, reply),
        }),
      );
    }
    for (const accessToken of [null, "", "  ", "x".repeat(32_769)]) {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: wrapPdfReaderMessage(owner, { ...reply, accessToken }),
        }),
      );
    }
    expect(await authService.getAccessToken()).toBeNull();
    await vi.advanceTimersByTimeAsync(15_001);
    await failure;
    expect(state.isNativePdfSessionActive()).toBe(true);
    window.dispatchEvent(
      new MessageEvent("message", { data: wrapPdfReaderMessage(owner, reply) }),
    );
    expect(await authService.getAccessToken()).toBeNull();
    const next = runtime.reconnectNativePdfSession();
    const nextId = JSON.parse(post.mock.calls[1][0]).message.requestId;
    window.dispatchEvent(
      new MessageEvent("message", {
        data: wrapPdfReaderMessage(owner, { ...reply, requestId: nextId }),
      }),
    );
    await next;
    expect(await authService.getAccessToken()).toBe("new-token");
    await runtime.reconnectNativePdfSession();
    expect(post).toHaveBeenCalledTimes(2);
    expect(localStorage.length).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("retires leased admission when its bearer is removed", async () => {
    const runtime = await import("./nativePdfRuntime");
    const state = await import("./nativePdfSession");
    const { authService } = await import("@noquitlingo/api");
    runtime.initializeNativePdfRuntime();
    runtime.applyNativePdfAuthToken(null);
    expect(state.isNativePdfSessionActive()).toBe(false);
    expect(await authService.getAccessToken()).toBeNull();
    expect(cache.setScope).toHaveBeenLastCalledWith(null);
  });
  it("forwards only successful, current-scope PDF mutations without request bodies or credentials", async () => {
    const runtime = await import("./nativePdfRuntime");
    const { authService, publishApiMutation } =
      await import("@noquitlingo/api");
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
      "noquitlingo:desktop-local-profile-id",
      "unrelated-profile",
    );
    const before = { ...localStorage };
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 200 }));
    vi.stubGlobal("fetch", fetch);
    const runtime = await import("./nativePdfRuntime");
    const { authService } = await import("@noquitlingo/api");
    expect(runtime.initializeNativePdfRuntime()).toBe("native");
    expect(cache.setScope).toHaveBeenCalledWith(session().scope);
    expect(authService.getSessionScope()).toBe(session().scope);
    expect(fetch).not.toHaveBeenCalled();
    expect(window.__noQuitLingoNativePdfBootstrap).toBeUndefined();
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
    expect(response.status).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].credentials).toBe("omit");
  });

  it("coalesces HTTP and PDF.js renewal, correlates replies, and retries each original request once", async () => {
    const owner = session();
    window.__noQuitLingoNativePdfBootstrap = {
      session: owner,
      accessToken: "native-token",
    };
    const runtime = await import("./nativePdfRuntime");
    const { authService } = await import("@noquitlingo/api");
    runtime.initializeNativePdfRuntime();
    const seen: Array<{
      url: unknown;
      bearer: string | null;
      body: unknown;
      credentials: unknown;
    }> = [];
    const fetch = vi.fn(async (url: unknown, options: RequestInit) => {
      const bearer = new Headers(options.headers).get("authorization");
      seen.push({
        url,
        bearer,
        body: options.body,
        credentials: options.credentials,
      });
      return new Response(null, {
        status: bearer === "Bearer native-token" ? 401 : 200,
      });
    });
    vi.stubGlobal("fetch", fetch);
    const refresh = vi.spyOn(authService, "refreshAccessToken");
    const post = vi.mocked(window.ReactNativeWebView!.postMessage);
    const requests = [
      authService.authFetch("/api/content/bundle", {
        method: "POST",
        body: "original-body",
        credentials: "include",
      }),
      authService.authFetch("/api/content/progress"),
    ];
    await vi.waitFor(() => {
      expect(fetch).toHaveBeenCalledTimes(2);
      expect(post).toHaveBeenCalledTimes(1);
    });
    const { requestId } = JSON.parse(post.mock.calls[0][0]).message;
    expect(JSON.parse(post.mock.calls[0][0]).message).toEqual({
      type: "PDF_AUTH_REQUIRED",
      sourceId: owner.sourceId,
      requestId,
    });
    const bytes = runtime.refreshNativePdfAuthentication("native-token");
    expect(post).toHaveBeenCalledTimes(1);
    const reply = { type: "SET_AUTH", requestId, accessToken: "renewed-token" };
    for (const [scope, message] of [
      [owner, { ...reply, requestId: requestId + 1 }],
      [{ ...owner, id: "retired-native-session" }, reply],
    ] as const) {
      window.dispatchEvent(
        new MessageEvent("message", {
          data: wrapPdfReaderMessage(scope, message),
        }),
      );
      expect(await authService.getAccessToken()).toBe("native-token");
      expect(fetch).toHaveBeenCalledTimes(2);
    }
    window.dispatchEvent(
      new MessageEvent("message", { data: wrapPdfReaderMessage(owner, reply) }),
    );
    const [first, second] = await Promise.all(requests);
    await bytes;
    expect(first.status).toBe(200);
    expect(second.status).toBe(200);
    expect(seen).toEqual([
      {
        url: `${owner.baseUrl}/api/content/bundle`,
        bearer: "Bearer native-token",
        body: "original-body",
        credentials: "omit",
      },
      {
        url: `${owner.baseUrl}/api/content/progress`,
        bearer: "Bearer native-token",
        body: undefined,
        credentials: "omit",
      },
      {
        url: `${owner.baseUrl}/api/content/bundle`,
        bearer: "Bearer renewed-token",
        body: "original-body",
        credentials: "omit",
      },
      {
        url: `${owner.baseUrl}/api/content/progress`,
        bearer: "Bearer renewed-token",
        body: undefined,
        credentials: "omit",
      },
    ]);
    expect(refresh).not.toHaveBeenCalled();
    window.dispatchEvent(
      new MessageEvent("message", {
        data: wrapPdfReaderMessage(owner, {
          ...reply,
          accessToken: "late-token",
        }),
      }),
    );
    expect(await authService.getAccessToken()).toBe("renewed-token");
    expect(localStorage.length).toBe(0);
  });

  it("returns a final denial after one retry without recursive renewal", async () => {
    const owner = session();
    window.__noQuitLingoNativePdfBootstrap = {
      session: owner,
      accessToken: "native-token",
    };
    const runtime = await import("./nativePdfRuntime");
    const { authService } = await import("@noquitlingo/api");
    runtime.initializeNativePdfRuntime();
    const fetch = vi.fn(async () => new Response(null, { status: 401 }));
    vi.stubGlobal("fetch", fetch);
    const post = vi.mocked(window.ReactNativeWebView!.postMessage);
    const request = authService.authFetch("/api/content/bundle");
    await vi.waitFor(() => expect(post).toHaveBeenCalledTimes(1));
    const { requestId } = JSON.parse(post.mock.calls[0][0]).message;
    window.dispatchEvent(
      new MessageEvent("message", {
        data: wrapPdfReaderMessage(owner, {
          type: "SET_AUTH",
          requestId,
          accessToken: "still-rejected-token",
        }),
      }),
    );
    expect((await request).status).toBe(401);
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(post).toHaveBeenCalledTimes(1);
  });

  it("bounds a lost credential reply, ignores its late response, and rejects renewal on retirement", async () => {
    vi.useFakeTimers();
    const owner = session();
    window.__noQuitLingoNativePdfBootstrap = {
      session: owner,
      accessToken: "native-token",
    };
    const runtime = await import("./nativePdfRuntime");
    const { authService } = await import("@noquitlingo/api");
    runtime.initializeNativePdfRuntime();
    const post = vi.mocked(window.ReactNativeWebView!.postMessage);
    const first = expect(
      runtime.refreshNativePdfAuthentication("native-token"),
    ).rejects.toMatchObject({ status: 503 });
    const firstId = JSON.parse(post.mock.calls[0][0]).message.requestId;
    await vi.advanceTimersByTimeAsync(15_001);
    await first;
    const second = expect(
      runtime.refreshNativePdfAuthentication("native-token"),
    ).rejects.toMatchObject({ status: 401 });
    expect(JSON.parse(post.mock.calls[1][0]).message.requestId).toBeGreaterThan(
      firstId,
    );
    window.dispatchEvent(
      new MessageEvent("message", {
        data: wrapPdfReaderMessage(owner, {
          type: "SET_AUTH",
          requestId: firstId,
          accessToken: "late-token",
        }),
      }),
    );
    expect(await authService.getAccessToken()).toBe("native-token");
    window.dispatchEvent(new Event("pagehide"));
    await second;
    expect(await authService.getAccessToken()).toBeNull();
    await expect(
      runtime.refreshNativePdfAuthentication(),
    ).rejects.toMatchObject({ status: 401 });
    expect(post).toHaveBeenCalledTimes(2);
  });

  it("retires synchronously, rejects late responses and tokens, and never resolves URLs through a different browser account", async () => {
    const owner = session();
    window.__noQuitLingoNativePdfBootstrap = {
      session: owner,
      accessToken: "native-token",
    };
    const runtime = await import("./nativePdfRuntime");
    const state = await import("./nativePdfSession");
    const { authService } = await import("@noquitlingo/api");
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
      window.__noQuitLingoNativePdfBootstrap =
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
