// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";

import { SUPPORTED_UI_LOCALES } from "@noquitlingo/i18n";
import {
  wrapPdfReaderMessage,
  type PdfReaderSession,
} from "@noquitlingo/shared";
import { activateNativePdfSession } from "../../lib/nativePdfSession";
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
          retry: true,
        }),
      ),
    ).toEqual({
      type: "SET_AUTH",
      accessToken: "fresh-token",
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
    for (const locale of SUPPORTED_UI_LOCALES) {
      expect(
        parseNativeToPdfReaderMessage(
          JSON.stringify({ type: "SET_LOCALE", locale }),
        ),
      ).toEqual({
        type: "SET_LOCALE",
        locale,
      });
    }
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
        JSON.stringify({ type: "SET_LOCALE", locale: "it-IT" }),
      ),
    ).toBeNull();
    expect(parseNativeToPdfReaderMessage("not json")).toBeNull();
    expect(
      parseNativeToPdfReaderMessage({
        type: "SET_AUTH",
        accessToken: "token",
        baseUrl: "https://other.test",
      }),
    ).toBeNull();
  });

  it("leaves correlated credential replies to the runtime, never the UI reload handler", () => {
    for (const requestId of [1, 2, null, "1", -1]) {
      expect(
        parseNativeToPdfReaderMessage({
          type: "SET_AUTH",
          accessToken: "renewed-token",
          requestId,
          retry: true,
        }),
      ).toBeNull();
    }
  });

  it("posts reader messages to React Native WebView when available", () => {
    const postMessage = vi.fn();
    window.ReactNativeWebView = { postMessage };
    const session: PdfReaderSession = {
      version: 1,
      id: "native-test-session-0001",
      scope: '["https://api.test","account"]',
      sourceId: "pdf:item:0",
      baseUrl: "https://api.test",
      displayUntil: Date.now() + 60_000,
    };
    activateNativePdfSession(session);

    postPdfReaderMessage({
      type: "PAGE_CHANGED",
      sourceId: "pdf:item:0",
      pageIndex: 2,
    });

    expect(postMessage).toHaveBeenCalledWith(
      wrapPdfReaderMessage(session, {
        type: "PAGE_CHANGED",
        sourceId: "pdf:item:0",
        pageIndex: 2,
      }),
    );

    window.ReactNativeWebView = undefined;
  });
});
