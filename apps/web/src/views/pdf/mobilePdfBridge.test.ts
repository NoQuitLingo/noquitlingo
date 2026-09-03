// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";

import {
  parseNativeToPdfReaderMessage,
  postPdfReaderMessage,
} from "./mobilePdfBridge";

describe("mobile PDF bridge", () => {
  it("parses only known native-to-reader commands", () => {
    expect(
      parseNativeToPdfReaderMessage(
        JSON.stringify({ type: "GO_TO_PAGE", pageIndex: 4 }),
      ),
    ).toEqual({
      type: "GO_TO_PAGE",
      pageIndex: 4,
    });
    expect(
      parseNativeToPdfReaderMessage(
        JSON.stringify({
          type: "SET_AUTH",
          accessToken: "fresh-token",
          baseUrl: "https://api.example.test",
          retry: true,
        }),
      ),
    ).toEqual({
      type: "SET_AUTH",
      accessToken: "fresh-token",
      baseUrl: "https://api.example.test",
      retry: true,
    });
    expect(
      parseNativeToPdfReaderMessage(
        JSON.stringify({ type: "SET_THEME", colorScheme: "dark" }),
      ),
    ).toEqual({
      type: "SET_THEME",
      colorScheme: "dark",
    });
    expect(
      parseNativeToPdfReaderMessage(
        JSON.stringify({ type: "SET_LOCALE", locale: "zh-CN" }),
      ),
    ).toEqual({
      type: "SET_LOCALE",
      locale: "zh-CN",
    });
    expect(
      parseNativeToPdfReaderMessage(
        JSON.stringify({ type: "GO_TO_PAGE", pageIndex: "4" }),
      ),
    ).toBeNull();
    expect(
      parseNativeToPdfReaderMessage(
        JSON.stringify({ type: "SET_THEME", colorScheme: "sepia" }),
      ),
    ).toBeNull();
    expect(
      parseNativeToPdfReaderMessage(
        JSON.stringify({ type: "SET_LOCALE", locale: "fr-FR" }),
      ),
    ).toBeNull();
    expect(parseNativeToPdfReaderMessage("not json")).toBeNull();
  });

  it("posts reader messages to React Native WebView when available", () => {
    const postMessage = vi.fn();
    window.ReactNativeWebView = { postMessage };

    postPdfReaderMessage({
      type: "PAGE_CHANGED",
      sourceId: "pdf:item:0",
      pageIndex: 2,
    });

    expect(postMessage).toHaveBeenCalledWith(
      JSON.stringify({
        type: "PAGE_CHANGED",
        sourceId: "pdf:item:0",
        pageIndex: 2,
      }),
    );

    window.ReactNativeWebView = undefined;
  });
});
