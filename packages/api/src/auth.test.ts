import { afterEach, describe, expect, it, vi } from "vitest";

import { ApiError, AuthService } from "./auth";

const memoryStorage = {
  getItem: vi.fn(() => null),
  setItem: vi.fn(),
  removeItem: vi.fn(),
};

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

describe("AuthService API errors", () => {
  it("preserves object detail payloads while exposing their message", async () => {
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
    )
      .rejects.toMatchObject({
        name: "ApiError",
        status: 422,
        message: "Local book conversion failed",
        details: {
          message: "Local book conversion failed",
          error: "ebook-convert failed: DRMError",
        },
      } satisfies Partial<ApiError>);
  });
});

describe("AuthService headers", () => {
  it("preserves custom headers passed as a Headers instance", async () => {
    const service = new AuthService(memoryStorage);
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await service.authFetch("/api/content/continue", {
      headers: new Headers({
        "X-Lumora-Local-Profile-Id": "local-profile-1",
      }),
    });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("X-Lumora-Local-Profile-Id")).toBe("local-profile-1");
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
          "X-Lumora-Local-Profile-Id": "local-profile-1",
        }),
      },
    );

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("X-Lumora-Local-Profile-Id")).toBe("local-profile-1");
    expect(headers.get("Content-Type")).toBe("application/json");
  });

  it("adds request header provider values to direct package API calls", async () => {
    const service = new AuthService(memoryStorage);
    service.setRequestHeadersProvider(() => ({
      "X-Lumora-Local-Profile-Id": "local-profile-1",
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
    expect(headers.get("X-Lumora-Local-Profile-Id")).toBe("local-profile-1");
    expect(headers.get("Content-Type")).toBe("application/json");
  });

  it("does not overwrite explicit request headers with provider values", async () => {
    const service = new AuthService(memoryStorage);
    service.setRequestHeadersProvider(() => ({
      "X-Lumora-Local-Profile-Id": "provider-profile",
    }));
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }));
    vi.stubGlobal("fetch", fetchMock);

    await service.authFetch("/api/content/continue", {
      headers: new Headers({
        "X-Lumora-Local-Profile-Id": "explicit-profile",
      }),
    });

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit;
    const headers = new Headers(init.headers);
    expect(headers.get("X-Lumora-Local-Profile-Id")).toBe("explicit-profile");
  });
});
