import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("./backendEndpoint", () => ({
  resolveApiUrl: vi.fn((path: string) => `https://api.example.com${path}`),
}));

import {
  buildContentAssetUrl,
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
});

describe("buildContentAssetUrl", () => {
  it("appends token fallback for content asset URLs", () => {
    localStorage.setItem("access_token", "demo-token");
    const url = buildContentAssetUrl("epub:book:1", "article_3/images/a.jpg");
    expect(url).toContain("https://api.example.com/api/content/asset?");
    expect(url).toContain("token=demo-token");
  });
});

describe("resolveCoverImageUrl", () => {
  it("normalizes naked base64 payload into data URL", () => {
    const rawBase64 = "iVBORw0KGgoAAAANSUhEUgAAAAUA";
    const url = resolveCoverImageUrl(rawBase64);
    expect(url).toMatch(/^data:image\/png;base64,/);
  });
});
