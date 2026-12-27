import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./backendEndpoint", () => ({
  resolveApiUrl: vi.fn((path: string) => `https://api.example.com${path}`),
}));

import {
  buildContentAssetUrl,
  buildContentImageUrl,
  isOriginalImageDeliverySource,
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
        "https://api.example.com/noquitlingo/api/content/audiobook/books/rss-book/cover",
      ),
    ).toBe(
      "https://api.example.com/noquitlingo/api/content/audiobook/books/rss-book/cover?token=demo-token",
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

describe("original image selection", () => {
  const revision = "a".repeat(64);
  const uri = `/api/content/delivery/image/42/images/${"b".repeat(64)}?revision=${revision}`;
  const raw = () =>
    buildContentAssetUrl("epub:opaque-book@u8:2", "Images/page.png", {
      documentRevision: revision,
    });
  const select = (hints: unknown) =>
    buildContentImageUrl("epub:opaque-book@u8:2", "Images/page.png", {
      kind: "epub",
      documentRevision: revision,
      imageDeliveryUrls: hints,
    });

  it("selects only the exact metadata hint without inferring item IDs or adding credentials", () => {
    localStorage.setItem("access_token", "synthetic-token");
    rememberDesktopLocalProfileForResourceUrls({
      localProfileId: "synthetic-profile",
    });
    expect(select({ "Images/page.png": uri })).toBe(
      `https://api.example.com${uri}`,
    );
    expect(select(undefined)).toBe(raw());
    expect(raw()).toContain("token=synthetic-token");
    expect(raw()).toContain("local_profile_id=synthetic-profile");
  });

  it.each([
    null,
    [],
    {},
    { "Images/unused.png": uri },
    { "Images/page.png": `${uri}&retry=1` },
    { "Images/page.png": `${uri}&token=secret` },
    { "Images/page.png": `https://api.example.com${uri}` },
    { "Images/page.png": `https://foreign.test${uri}` },
    { "Images/page.png": uri.replace(revision, "c".repeat(64)) },
    { "Images/page.png": uri.replace("/42/", "/logical-book/") },
  ])(
    "keeps invalid or unadvertised hint %j on the unchanged raw route",
    (hints) => {
      expect(select(hints)).toBe(raw());
    },
  );

  it("requires Comic hints to match both page and exact document revision", () => {
    const documentRevision = `sha256:${revision}`;
    const pageUri = `/api/content/delivery/image/73/pages/1?${new URLSearchParams({ revision: documentRevision })}`;
    const options = {
      kind: "comic" as const,
      documentRevision,
      imageDeliveryUrls: { "pages/1": pageUri, "pages/2": pageUri },
    };
    expect(buildContentImageUrl("comic:opaque:0", "pages/1", options)).toBe(
      `https://api.example.com${pageUri}`,
    );
    expect(buildContentImageUrl("comic:opaque:0", "pages/2", options)).toBe(
      buildContentAssetUrl("comic:opaque:0", "pages/2", { documentRevision }),
    );
  });

  it("marks foreign and malformed negotiation routes as non-browser sources", () => {
    expect(
      isOriginalImageDeliverySource(`https://foreign.test${uri}&retry=1`),
    ).toBe(true);
    expect(
      isOriginalImageDeliverySource(uri.replace("/image/", "/%69mage/")),
    ).toBe(true);
    expect(isOriginalImageDeliverySource(raw())).toBe(false);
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
