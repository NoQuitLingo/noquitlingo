import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, AuthService, subscribeApiRequestObserver } from "./auth";

const memoryStorage = {
  getItem: vi.fn(() => null),
  setItem: vi.fn(),
  removeItem: vi.fn(),
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("AuthService refresh token fallback", () => {
  it("sends and rotates the stored refresh token", async () => {
    const values = new Map([["refresh_token", "stored-refresh-token"]]);
    const service = new AuthService({
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
      removeItem: (key) => {
        values.delete(key);
      },
    });
    service.setBaseUrl("https://api.example.com");
    const fetch = vi.fn().mockResolvedValue(
      Response.json({
        access_token: "new-access-token",
        refresh_token: "new-refresh-token",
        expires_in: 3600,
      }),
    );
    vi.stubGlobal("fetch", fetch);
    await service.refreshAccessToken();
    expect(fetch).toHaveBeenCalledWith(
      "https://api.example.com/api/auth/refresh",
      expect.objectContaining({
        method: "POST",
        credentials: "include",
        body: JSON.stringify({ refresh_token: "stored-refresh-token" }),
      }),
    );
    expect(values.get("refresh_token")).toBe("new-refresh-token");
  });
});

describe("AuthService API errors", () => {
  it("does not promote legacy detail payloads into product-facing errors", async () => {
    const service = new AuthService(memoryStorage);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            detail: {
              message: "Local book conversion failed",
              error: "ebook-convert failed: DRMError",
            },
          }),
          {
            status: 422,
            headers: { "Content-Type": "application/json" },
          },
        ),
      ),
    );

    await expect(
      service.get("/api/content/units/epub?item_id=book&include_status=true"),
    ).rejects.toMatchObject({
      name: "ApiError",
      status: 422,
      message: "Request failed with status 422.",
      code: "request.failed",
      params: {},
      retryable: false,
    } satisfies Partial<ApiError>);
  });

  it("parses the structured error contract and support code", async () => {
    const service = new AuthService(memoryStorage);
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            error: "service.unavailable",
            message: "The service could not complete the request.",
            params: { operation: "continue" },
            retryable: true,
            request_id: "request-123",
          }),
          {
            status: 500,
            headers: { "Content-Type": "application/json" },
          },
        ),
      ),
    );

    await expect(service.get("/api/content/continue")).rejects.toMatchObject({
      name: "ApiError",
      status: 500,
      message: "The service could not complete the request.",
      code: "service.unavailable",
      params: { operation: "continue" },
      retryable: true,
      requestId: "request-123",
    } satisfies Partial<ApiError>);
  });
});

describe("AuthService multipart forms", () => {
  it("posts FormData without overriding its multipart boundary", async () => {
    const service = new AuthService(memoryStorage);
    const fetch = vi
      .fn()
      .mockResolvedValue(Response.json({ status: "queued" }, { status: 202 }));
    vi.stubGlobal("fetch", fetch);
    const formData = new FormData();
    formData.append("file", new Blob(["book"]), "book.epub");

    await expect(
      service.postForm("/api/content/uploads", formData, {
        mutationNotification: "none",
      }),
    ).resolves.toEqual({ status: "queued" });

    const [, request] = fetch.mock.calls[0];
    expect(request).toMatchObject({ method: "POST", body: formData });
    expect(request.headers).toBeInstanceOf(Headers);
    expect(request.headers.has("content-type")).toBe(false);
    expect(request).not.toHaveProperty("mutationNotification");
  });
});

describe("AuthService local admission fences", () => {
  it("retires credential work on expiry without retiring an admitted local owner", async () => {
    const service = new AuthService(memoryStorage);
    service.setSessionScope("account-a");
    const local = service.captureLocalAdmissionGuard();
    const remote = service.captureRuntimeGuard();
    await service.clearTokens("expired");
    expect(remote()).toBe(false);
    expect(local()).toBe(true);
    await service.clearTokens("revoked");
    expect(local()).toBe(false);
  });

  it("defers credentialless native account HTTP without treating a cookie/401 as local authority", async () => {
    const service = new AuthService(memoryStorage);
    service.setRetainedLocalAccessEnabled(true);
    service.setSessionScope("native-account");
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await expect(
      service.authFetch("/api/content/bundle"),
    ).rejects.toMatchObject({ status: 503 });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("keeps the admitted host missing-bearer fence installed during expired token deletion", async () => {
    const service = new AuthService(memoryStorage);
    service.setTokenRefreshOwner("host");
    service.setHostTokenRefreshHandler(vi.fn());
    const fetch = vi.fn();
    vi.stubGlobal("fetch", fetch);
    await service.clearTokens("expired");
    await expect(
      service.authFetch("/api/content/bundle"),
    ).rejects.toMatchObject({ status: 503 });
    expect(fetch).not.toHaveBeenCalled();
  });

  it("retires A -> B -> A, explicit removal, logout, storage and origin changes", async () => {
    const service = new AuthService(memoryStorage);
    service.setSessionScope("account-a");
    const oldA = service.captureLocalAdmissionGuard();
    service.setSessionScope("account-b");
    service.setSessionScope("account-a");
    expect(oldA()).toBe(false);
    const beforeRemoval = service.captureLocalAdmissionGuard();
    await service.forgetCachedSession();
    expect(beforeRemoval()).toBe(false);
    const beforeLogout = service.captureLocalAdmissionGuard();
    await service.clearTokens("logout");
    expect(beforeLogout()).toBe(false);
    const beforeStorage = service.captureLocalAdmissionGuard();
    service.setStorage({ ...memoryStorage });
    expect(beforeStorage()).toBe(false);
    const beforeOrigin = service.captureLocalAdmissionGuard();
    service.setBaseUrl("https://other.example.test");
    expect(beforeOrigin()).toBe(false);
  });
});

describe("AuthService access token subscriptions", () => {
  it.each([401, 200])(
    "leaves host-owned token refresh to native even for expired tokens and HTTP %s",
    async (status) => {
      const storage = {
        ...memoryStorage,
        getItem: vi.fn((key: string) =>
          key === "access_token"
            ? "native-access"
            : key === "refresh_token"
              ? "unrelated-refresh"
              : "1",
        ),
      };
      const service = new AuthService(storage);
      service.setBaseUrl("https://native.example.test");
      service.setTokenRefreshOwner("host");
      const fetch = vi.fn().mockResolvedValue(new Response(null, { status }));
      vi.stubGlobal("fetch", fetch);
      const response = await service.authFetch("/api/content/bundle", {
        credentials: "include",
      });
      expect(response.status).toBe(status);
      expect(fetch).toHaveBeenCalledTimes(1);
      const [url, options] = fetch.mock.calls[0];
      expect(url).toBe("https://native.example.test/api/content/bundle");
      expect(options.credentials).toBe("omit");
      expect(options.headers.get("authorization")).toBe("Bearer native-access");
      await expect(service.refreshAccessToken()).rejects.toMatchObject({
        name: "AuthSessionExpiredError",
      });
      expect(fetch).toHaveBeenCalledTimes(1);
      expect(storage.removeItem).not.toHaveBeenCalled();
    },
  );

  it("defers credentialless native HTTP without a request or renewal, but keeps tokenless Local-Only", async () => {
    const storage = { ...memoryStorage, getItem: vi.fn(() => null) };
    const service = new AuthService(storage);
    service.setBaseUrl("https://native.example.test");
    service.setTokenRefreshOwner("host");
    const renewal = vi.fn();
    service.setHostTokenRefreshHandler(renewal);
    const fetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetch);
    await expect(
      service.authFetch("/api/content/bundle", { credentials: "include" }),
    ).rejects.toMatchObject({ status: 503 });
    expect(fetch).not.toHaveBeenCalled();
    expect(renewal).not.toHaveBeenCalled();
    expect(storage.removeItem).not.toHaveBeenCalled();
    service.setHostTokenRefreshHandler(null);
    await expect(
      service.authFetch("/api/content/bundle"),
    ).resolves.toMatchObject({ status: 204 });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch.mock.calls[0][1].credentials).toBe("omit");
  });

  it("publishes persisted token changes and stops after unsubscribe", async () => {
    const service = new AuthService(memoryStorage);
    const listener = vi.fn();
    const unsubscribe = service.subscribeAccessToken(listener);

    await service.setAccessToken("fresh-token", 900, "refresh-token");
    await service.clearTokens();

    expect(listener).toHaveBeenNthCalledWith(1, "fresh-token");
    expect(listener).toHaveBeenNthCalledWith(2, null);

    unsubscribe();
    await service.setAccessToken("later-token", 900);
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("does not let a subscriber failure break token persistence", async () => {
    const service = new AuthService(memoryStorage);
    service.subscribeAccessToken(() => {
      throw new Error("render listener failed");
    });

    await expect(
      service.setAccessToken("fresh-token", 900),
    ).resolves.toBeUndefined();
    expect(memoryStorage.setItem).toHaveBeenCalledWith(
      "access_token",
      "fresh-token",
    );
  });
});

describe("AuthService password changes", () => {
  it("persists the rotated session returned after a password change", async () => {
    const values = new Map<string, string>([
      ["access_token", "old-access"],
      ["refresh_token", "old-refresh"],
      ["token_expiry", String(Date.now() + 300_000)],
    ]);
    const storage = {
      getItem: vi.fn((key: string) => values.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        values.set(key, value);
      }),
      removeItem: vi.fn((key: string) => {
        values.delete(key);
      }),
    };
    const service = new AuthService(storage);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          message: "Password changed successfully",
          access_token: "rotated-access",
          refresh_token: "rotated-refresh",
          token_type: "bearer",
          expires_in: 900,
        }),
        {
          status: 200,
          headers: { "Content-Type": "application/json" },
        },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    await service.changePassword("old-password", "new-password");

    expect(values.get("access_token")).toBe("rotated-access");
    expect(values.get("refresh_token")).toBe("rotated-refresh");
    expect(Number(values.get("token_expiry"))).toBeGreaterThan(Date.now());
    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get("Authorization")).toBe(
      "Bearer old-access",
    );
    expect(init.credentials).toBe("include");
  });
});

describe("AuthService headers", () => {
  it("uses a supplied fetch implementation without bypassing auth headers", async () => {
    const storage = {
      ...memoryStorage,
      getItem: vi.fn((key: string) => {
        if (key === "access_token") return "token-from-storage";
        if (key === "token_expiry") return String(Date.now() + 300_000);
        return null;
      }),
    };
    const service = new AuthService(storage);
    const customFetch = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal(
      "fetch",
      vi.fn(() => {
        throw new Error("global fetch must not be used");
      }),
    );

    await service.authFetch(
      "/api/speech-synthesis",
      { method: "POST" },
      customFetch,
    );

    const init = customFetch.mock.calls[0]?.[1] as RequestInit;
    expect(new Headers(init.headers).get("Authorization")).toBe(
      "Bearer token-from-storage",
    );
  });

  it("preserves custom headers passed as a Headers instance", async () => {
    const service = new AuthService(memoryStorage);
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await service.authFetch("/api/content/continue", {
      headers: new Headers({
        "X-NoQuitLingo-Local-Profile-Id": "local-profile-1",
      }),
    });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("X-NoQuitLingo-Local-Profile-Id")).toBe(
      "local-profile-1",
    );
  });

  it("preserves custom Headers instance values while adding JSON content type", async () => {
    const service = new AuthService(memoryStorage);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await service.post(
      "/api/settings/wordbooks",
      { name: "Review" },
      {
        headers: new Headers({
          "X-NoQuitLingo-Local-Profile-Id": "local-profile-1",
        }),
      },
    );

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("X-NoQuitLingo-Local-Profile-Id")).toBe(
      "local-profile-1",
    );
    expect(headers.get("Content-Type")).toBe("application/json");
  });

  it("adds request header provider values to direct package API calls", async () => {
    const service = new AuthService(memoryStorage);
    service.setRequestHeadersProvider(() => ({
      "X-NoQuitLingo-Local-Profile-Id": "local-profile-1",
    }));
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    await service.post("/api/sentence-study/detect-collocations-batch", {
      sentences: ["Works locally."],
    });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("X-NoQuitLingo-Local-Profile-Id")).toBe(
      "local-profile-1",
    );
    expect(headers.get("Content-Type")).toBe("application/json");
  });

  it("does not overwrite explicit request headers with provider values", async () => {
    const service = new AuthService(memoryStorage);
    service.setRequestHeadersProvider(() => ({
      "X-NoQuitLingo-Local-Profile-Id": "provider-profile",
    }));
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await service.authFetch("/api/content/continue", {
      headers: new Headers({
        "X-NoQuitLingo-Local-Profile-Id": "explicit-profile",
      }),
    });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("X-NoQuitLingo-Local-Profile-Id")).toBe(
      "explicit-profile",
    );
  });
});

describe("AuthService request observations", () => {
  it("reports timing metadata without query strings, headers, or bodies", async () => {
    const service = new AuthService(memoryStorage);
    service.setBaseUrl("https://api.example.test");
    const observer = vi.fn();
    const unsubscribe = subscribeApiRequestObserver(observer);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: {
          "Content-Type": "application/json",
          "Content-Length": "11",
          "X-Request-ID": "request-42",
        },
      }),
    );

    await service.authFetch(
      "/api/content/bundle?source_id=private-value",
      {
        method: "POST",
        headers: { Authorization: "secret" },
        body: JSON.stringify({ sentence: "private sentence" }),
      },
      fetchMock,
    );
    unsubscribe();

    expect(observer).toHaveBeenCalledWith(
      expect.objectContaining({
        method: "POST",
        path: "/api/content/bundle",
        status: 200,
        responseBytes: 11,
        retryCount: 0,
        errorName: null,
      }),
    );
    expect(JSON.stringify(observer.mock.calls)).not.toContain("private-value");
    expect(JSON.stringify(observer.mock.calls)).not.toContain(
      "private sentence",
    );
    expect(JSON.stringify(observer.mock.calls)).not.toContain("secret");
  });
});
