import { describe, expect, it } from "vitest";

import {
  parseArgs,
  redactSensitive,
  selectReactNativeTarget,
  summarizeNetworkEvents,
} from "./mobile-cdp-collect.mjs";

describe("mobile-cdp-collect", () => {
  it("parses capture options from CLI arguments", () => {
    expect(
      parseArgs([
        "--metro",
        "http://127.0.0.1:8081",
        "--app-id",
        "com.noquitlingo.practice.linkeddev",
        "--out",
        "report.json",
        "--duration-ms",
        "2500",
        "--reload",
        "--network-bodies",
        "--body-limit",
        "128",
      ]),
    ).toMatchObject({
      metro: "http://127.0.0.1:8081",
      appId: "com.noquitlingo.practice.linkeddev",
      out: "report.json",
      durationMs: 2500,
      reload: true,
      networkBodies: true,
      bodyLimit: 128,
    });
  });

  it("selects the app target by app id before using React Native fallback", () => {
    const targets = [
      {
        title: "other",
        type: "node",
        reactNative: {},
        webSocketDebuggerUrl: "ws://other",
      },
      {
        title: "com.noquitlingo.practice (emulator)",
        appId: "com.noquitlingo.practice",
        type: "node",
        webSocketDebuggerUrl: "ws://selected",
      },
    ];

    expect(selectReactNativeTarget(targets, parseArgs([]))).toEqual(targets[1]);
  });

  it("redacts sensitive headers, bearer tokens, and token query params", () => {
    const input = {
      url: "http://localhost/api/content/asset?token=secret&v=1",
      headers: {
        Authorization: "Bearer abc.def.ghi",
        Cookie: "refresh_token=secret; session=abc",
        "X-Api-Key": "secret-key",
      },
      body: "Authorization: Bearer token-value",
    };

    expect(redactSensitive(input)).toEqual({
      url: "http://localhost/api/content/asset?token=<redacted>&v=1",
      headers: {
        Authorization: "<redacted>",
        Cookie: "<redacted>",
        "X-Api-Key": "<redacted>",
      },
      body: "Authorization: Bearer <redacted>",
    });
  });

  it("summarizes completed and failed network requests", () => {
    const events = [
      {
        method: "Network.requestWillBeSent",
        params: {
          requestId: "1",
          request: { method: "GET", url: "http://localhost/api/auth/me" },
          timestamp: 10,
        },
      },
      {
        method: "Network.responseReceived",
        params: {
          requestId: "1",
          response: { status: 200, mimeType: "application/json" },
          timestamp: 11,
        },
      },
      {
        method: "Network.loadingFinished",
        params: { requestId: "1", encodedDataLength: 123, timestamp: 12 },
      },
      {
        method: "Network.requestWillBeSent",
        params: {
          requestId: "2",
          request: { method: "POST", url: "http://localhost/api/logs" },
          timestamp: 20,
        },
      },
      {
        method: "Network.loadingFailed",
        params: { requestId: "2", errorText: "net::ERR_FAILED", timestamp: 21 },
      },
    ];

    expect(summarizeNetworkEvents(events)).toEqual([
      {
        requestId: "1",
        method: "GET",
        url: "http://localhost/api/auth/me",
        status: 200,
        mimeType: "application/json",
        encodedDataLength: 123,
        errorText: null,
        startTimestamp: 10,
        endTimestamp: 12,
      },
      {
        requestId: "2",
        method: "POST",
        url: "http://localhost/api/logs",
        status: null,
        mimeType: null,
        encodedDataLength: null,
        errorText: "net::ERR_FAILED",
        startTimestamp: 20,
        endTimestamp: 21,
      },
    ]);
  });
});
