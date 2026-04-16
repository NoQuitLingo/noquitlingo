import { describe, expect, it } from "vitest";

import { buildSourceLibraryCacheScope } from "./sourceLibraryCacheScope";

describe("sourceLibraryCacheScope", () => {
  it("uses fallback tokens for missing values", () => {
    expect(
      buildSourceLibraryCacheScope({
        activeAccountId: null,
        activeBackendBaseUrl: null,
        backendOverrideEnabled: false,
        backendOverrideBaseUrl: null,
      }),
    ).toBe("anonymous::default::override-disabled");
  });

  it("normalizes account and backend origins", () => {
    expect(
      buildSourceLibraryCacheScope({
        activeAccountId: " account-1 ",
        activeBackendBaseUrl: "HTTPS://Example.com:443/api/..",
        backendOverrideEnabled: true,
        backendOverrideBaseUrl: "http://127.0.0.1:8000/",
      }),
    ).toBe("account-1::https://example.com::http://127.0.0.1:8000");
  });

  it("uses an override fallback token when enabled without a URL", () => {
    expect(
      buildSourceLibraryCacheScope({
        activeAccountId: "demo",
        activeBackendBaseUrl: "http://localhost:8000",
        backendOverrideEnabled: true,
        backendOverrideBaseUrl: "   ",
      }),
    ).toBe("demo::http://localhost:8000::override");
  });
});
