import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./backendEndpoint", () => ({
  resolveApiUrl: vi.fn((path: string) => `https://api.example.com${path}`),
}));

import {
  buildContentAssetUrl,
  rememberDesktopLocalProfileForResourceUrls,
  resolveBackendResourceUrl,
  resolveCoverImageUrl,
} from "./mediaUrl";

function createMemoryStorage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return Array.from(map.keys())[index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

beforeEach(() => {
  if (typeof globalThis.localStorage === "undefined") {
    Object.defineProperty(globalThis, "localStorage", {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
  }
  localStorage.clear();
});

describe("resolveBackendResourceUrl", () => {
  it("resolves relative API paths against backend origin", () => {
    const url = resolveBackendResourceUrl("/api/content/audiobook/demo/audio");
    expect(url).toBe(
      "https://api.example.com/api/content/audiobook/demo/audio",
    );
  });

  it("keeps absolute external URLs unchanged", () => {
    const url = resolveBackendResourceUrl("https://cdn.example.com/img.jpg");
    expect(url).toBe("https://cdn.example.com/img.jpg");
  });

  it("does not append token fallback when disabled", () => {
    localStorage.setItem("access_token", "demo-token");
    const url = resolveBackendResourceUrl("/api/content/asset?path=cover.jpg", {
      accessTokenFallback: "never",
    });

    expect(url).toBe(
      "https://api.example.com/api/content/asset?path=cover.jpg",
    );
  });

  it("appends token fallback to absolute content asset URLs", () => {
    localStorage.setItem("access_token", "demo-token");
    const url = resolveBackendResourceUrl(
      "https://api.example.com/api/content/asset?path=cover.jpg",
    );

    expect(url).toBe(
      "https://api.example.com/api/content/asset?path=cover.jpg&token=demo-token",
    );
  });

  it("appends local profile fallback to content asset URLs", () => {
    rememberDesktopLocalProfileForResourceUrls({
      localProfileId: "local-profile-1",
    });

    const url = resolveBackendResourceUrl("/api/content/asset?path=cover.jpg");

    expect(url).toBe(
      "https://api.example.com/api/content/asset?path=cover.jpg&local_profile_id=local-profile-1",
    );
  });

  it("keeps token and local profile fallbacks together for desktop Local-Only assets", () => {
    localStorage.setItem("access_token", "demo-token");
    rememberDesktopLocalProfileForResourceUrls({
      localProfileId: "local-profile-1",
    });

    const url = resolveBackendResourceUrl("/api/content/asset?path=cover.jpg");

    expect(url).toBe(
      "https://api.example.com/api/content/asset?path=cover.jpg&token=demo-token&local_profile_id=local-profile-1",
    );
  });

  it("appends local profile fallback to podcast download URLs when requested", () => {
    rememberDesktopLocalProfileForResourceUrls({
      localProfileId: "local-profile-1",
    });

    const url = resolveBackendResourceUrl("/api/podcast/episode/42/download", {
      accessTokenFallback: "always",
    });

    expect(url).toBe(
      "https://api.example.com/api/podcast/episode/42/download?local_profile_id=local-profile-1",
    );
  });

  it("preserves existing asset token query parameters", () => {
    localStorage.setItem("access_token", "new-token");

    expect(
      resolveBackendResourceUrl(
        "https://api.example.com/api/content/asset?path=cover.jpg&token=old-token",
      ),
    ).toBe(
      "https://api.example.com/api/content/asset?path=cover.jpg&token=old-token",
    );

    expect(
      resolveBackendResourceUrl(
        "https://api.example.com/api/content/asset?path=cover.jpg&access_token=old-token",
      ),
    ).toBe(
      "https://api.example.com/api/content/asset?path=cover.jpg&access_token=old-token",
    );
  });

  it("appends token fallback to audiobook covers under a deployment path", () => {
    localStorage.setItem("access_token", "demo-token");

    expect(
      resolveBackendResourceUrl(
        "https://api.example.com/lumora/api/content/audiobook/books/rss-book/cover",
      ),
    ).toBe(
      "https://api.example.com/lumora/api/content/audiobook/books/rss-book/cover?token=demo-token",
    );
  });

  it("preserves audiobook cover capability tokens without adding a bearer token", () => {
    localStorage.setItem("access_token", "demo-token");

    expect(
      resolveBackendResourceUrl(
        "/api/content/audiobook/managed-book/cover?media_token=cover-capability",
      ),
    ).toBe(
      "https://api.example.com/api/content/audiobook/managed-book/cover?media_token=cover-capability",
    );
  });

  it("does not append token fallback to non-asset API URLs in auto mode", () => {
    localStorage.setItem("access_token", "demo-token");
    const url = resolveBackendResourceUrl("/api/podcast/session/ingest-v2");

    expect(url).toBe("https://api.example.com/api/podcast/session/ingest-v2");
  });

  it("keeps browser-native data and blob URLs unchanged", () => {
    expect(resolveBackendResourceUrl("data:image/png;base64,abc")).toBe(
      "data:image/png;base64,abc",
    );
    expect(resolveBackendResourceUrl("blob:https://web.example/id")).toBe(
      "blob:https://web.example/id",
    );
  });
});

describe("buildContentAssetUrl", () => {
  it("appends token fallback for content asset URLs", () => {
    localStorage.setItem("access_token", "demo-token");
    const url = buildContentAssetUrl("epub:book:1", "article_3/images/a.jpg");
    expect(url).toContain("https://api.example.com/api/content/asset?");
    expect(url).toContain("token=demo-token");
  });

  it("addresses PDF assets by document revision", () => {
    const revision = `sha256:${"a".repeat(64)}`;
    const url = new URL(
      buildContentAssetUrl("pdf:book:0", "pages/3", {
        documentRevision: revision,
      }),
    );

    expect(url.searchParams.get("source_id")).toBe("pdf:book:0");
    expect(url.searchParams.get("path")).toBe("pages/3");
    expect(url.searchParams.get("document_revision")).toBe(revision);
  });
});

describe("resolveCoverImageUrl", () => {
  it("resolves authenticated audiobook cover paths instead of treating them as base64", () => {
    localStorage.setItem("access_token", "demo-token");

    expect(
      resolveCoverImageUrl("/api/content/audiobook/books/rss-book/cover"),
    ).toBe(
      "https://api.example.com/api/content/audiobook/books/rss-book/cover?token=demo-token",
    );
  });

  it("normalizes naked base64 payload into data URL", () => {
    const rawBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAUA";
    const url = resolveCoverImageUrl(rawBase64);
    expect(url).toMatch(/^data:image\/png;base64,/);
  });
});
