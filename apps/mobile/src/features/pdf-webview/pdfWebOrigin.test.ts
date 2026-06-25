import { describe, expect, it } from "vitest";

import { resolveMobilePdfWebOrigin } from "./pdfWebOrigin";

describe("resolveMobilePdfWebOrigin", () => {
  it("uses the configured web base URL when provided", () => {
    expect(
      resolveMobilePdfWebOrigin({
        apiBaseUrl: "https://api.example.com",
        configuredWebBaseUrl: " https://web.example.com/ ",
      }),
    ).toBe("https://web.example.com");
  });

  it("keeps production PDF WebView on the deployed app origin", () => {
    expect(
      resolveMobilePdfWebOrigin({
        apiBaseUrl: "https://learn.example.com",
        isDev: false,
      }),
    ).toBe("https://learn.example.com");

    expect(
      resolveMobilePdfWebOrigin({
        apiBaseUrl: "http://203.0.113.10:8000",
        isDev: false,
      }),
    ).toBe("http://203.0.113.10:8000");
  });

  it("maps the explicit local backend port to the Vite dev server only in dev", () => {
    expect(
      resolveMobilePdfWebOrigin({
        apiBaseUrl: "http://192.168.0.101:8000",
        isDev: true,
      }),
    ).toBe("http://192.168.0.101:5173");
  });

  it("does not invent a Vite port for dev origins that are not the local backend port", () => {
    expect(
      resolveMobilePdfWebOrigin({
        apiBaseUrl: "https://learn.example.com",
        isDev: true,
      }),
    ).toBe("https://learn.example.com");
  });

  it("falls back to the Expo host when the dev API origin is not parseable", () => {
    expect(
      resolveMobilePdfWebOrigin({
        apiBaseUrl: "not a url",
        expoHostUri: "192.168.0.101:8081",
        isDev: true,
      }),
    ).toBe("http://192.168.0.101:5173");
  });
});
