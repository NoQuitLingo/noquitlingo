import { describe, expect, it } from "vitest";

import { buildSourceLibraryCacheScope } from "./cacheScope";

describe("buildSourceLibraryCacheScope", () => {
  it("changes scope when active account changes", () => {
    const first = buildSourceLibraryCacheScope({
      activeAccountId: "acct-a",
      activeBackendBaseUrl: "https://api.prod.example",
      backendOverrideEnabled: true,
      backendOverrideBaseUrl: "https://api.prod.example",
    });
    const second = buildSourceLibraryCacheScope({
      activeAccountId: "acct-b",
      activeBackendBaseUrl: "https://api.prod.example",
      backendOverrideEnabled: true,
      backendOverrideBaseUrl: "https://api.prod.example",
    });

    expect(first).not.toBe(second);
  });

  it("changes scope when backend origin changes", () => {
    const first = buildSourceLibraryCacheScope({
      activeAccountId: "acct-a",
      activeBackendBaseUrl: "https://api-a.example",
      backendOverrideEnabled: true,
      backendOverrideBaseUrl: "https://api-a.example",
    });
    const second = buildSourceLibraryCacheScope({
      activeAccountId: "acct-a",
      activeBackendBaseUrl: "https://api-b.example",
      backendOverrideEnabled: true,
      backendOverrideBaseUrl: "https://api-b.example",
    });

    expect(first).not.toBe(second);
  });

  it("normalizes casing and blanks for stable keys", () => {
    const first = buildSourceLibraryCacheScope({
      activeAccountId: " acct-a ",
      activeBackendBaseUrl: "HTTPS://API.PROD.EXAMPLE/",
      backendOverrideEnabled: true,
      backendOverrideBaseUrl: " https://api.prod.example/ ",
    });
    const second = buildSourceLibraryCacheScope({
      activeAccountId: "acct-a",
      activeBackendBaseUrl: "https://api.prod.example/",
      backendOverrideEnabled: true,
      backendOverrideBaseUrl: "https://api.prod.example/",
    });

    expect(first).toBe(second);
  });
});
