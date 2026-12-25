import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  readNativePdfBootstrap,
  waitForNativePdfBootstrap,
} from "./nativePdfSession";

beforeEach(() => {
  vi.useFakeTimers();
  delete window.ReactNativeWebView;
  delete window.__noQuitLingoNativePdfBootstrap;
});
afterEach(() => {
  vi.useRealTimers();
  delete window.ReactNativeWebView;
  delete window.__noQuitLingoNativePdfBootstrap;
});

const nativeBridge = () => {
  window.ReactNativeWebView = { postMessage: vi.fn() };
};
const retainedSession = () => ({
  version: 2,
  admission: "retained-local",
  displayUntil: null,
  id: "retained-bootstrap-0001",
  scope: '["https://native.test","alice"]',
  sourceId: "pdf:book:0",
  baseUrl: "https://native.test",
});

describe("native PDF bootstrap admission", () => {
  beforeEach(() => {
    nativeBridge();
    window.history.replaceState({}, "", "/mobile-pdf/book");
  });

  it.each([null, undefined])(
    "accepts retained local admission without credentials (%j)",
    (accessToken) => {
      Object.assign(window, {
        __noQuitLingoNativePdfBootstrap: {
          session: retainedSession(),
          accessToken,
        },
      });
      expect(readNativePdfBootstrap()).toEqual({
        session: retainedSession(),
        accessToken: null,
        colorScheme: undefined,
      });
      expect(window.__noQuitLingoNativePdfBootstrap).toBeUndefined();
    },
  );

  it("accepts a retained bearer without inventing a deadline", () => {
    Object.assign(window, {
      __noQuitLingoNativePdfBootstrap: {
        session: retainedSession(),
        accessToken: "native-token",
      },
    });
    expect(readNativePdfBootstrap()).toMatchObject({
      session: { version: 2, displayUntil: null },
      accessToken: "native-token",
    });
  });

  it.each([
    { accessToken: "" },
    { accessToken: "   " },
    { accessToken: "x".repeat(32_769) },
    { accessToken: 42 },
    { accessToken: {} },
    { session: { ...retainedSession(), admission: "online" } },
    { session: { ...retainedSession(), displayUntil: Date.now() + 60_000 } },
    { session: { ...retainedSession(), version: 1 } },
    { session: { ...retainedSession(), sourceId: "pdf:other:0" } },
    { session: { ...retainedSession(), baseUrl: "https://other.test" } },
    { session: { ...retainedSession(), scope: "alice" } },
  ])("rejects malformed retained bootstrap %#", (fields) => {
    Object.assign(window, {
      __noQuitLingoNativePdfBootstrap: {
        session: retainedSession(),
        accessToken: null,
        ...fields,
      },
    });
    expect(readNativePdfBootstrap()).toBeNull();
  });

  it.each(["missing", "null-token", "expired", "over-24h"])(
    "rejects invalid leased admission (%s)",
    (problem) => {
      Object.assign(window, {
        __noQuitLingoNativePdfBootstrap: {
          session: {
            ...retainedSession(),
            version: 1,
            admission: undefined,
            displayUntil:
              Date.now() +
              (problem === "expired"
                ? -1
                : problem === "over-24h"
                  ? 86_400_001
                  : 60_000),
          },
          ...(problem === "missing"
            ? {}
            : {
                accessToken: problem === "null-token" ? null : "native-token",
              }),
        },
      });
      expect(readNativePdfBootstrap()).toBeNull();
    },
  );
});

describe("native PDF bootstrap rendezvous", () => {
  it("does not wait or poll for ordinary browser startup", async () => {
    expect(await waitForNativePdfBootstrap()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([null, {}, { session: "invalid" }])(
    "passes a present bootstrap immediately to the existing validator (%j)",
    async (value) => {
      nativeBridge();
      Object.assign(window, { __noQuitLingoNativePdfBootstrap: value });
      expect(await waitForNativePdfBootstrap()).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(window.__noQuitLingoNativePdfBootstrap).toBe(value);
    },
  );

  it("waits for late Android injection without consuming or copying credentials", async () => {
    nativeBridge();
    const completed = vi.fn();
    const pending = waitForNativePdfBootstrap().then(completed);
    await vi.advanceTimersByTimeAsync(64);
    expect(completed).not.toHaveBeenCalled();
    const value = { session: "validated later", accessToken: "fixture-only" };
    Object.assign(window, { __noQuitLingoNativePdfBootstrap: value });
    await vi.advanceTimersByTimeAsync(16);
    await pending;
    expect(completed).toHaveBeenCalledExactlyOnceWith(true);
    expect(window.__noQuitLingoNativePdfBootstrap).toBe(value);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops waiting at the deadline without inventing native admission", async () => {
    nativeBridge();
    const pending = waitForNativePdfBootstrap();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await pending).toBe(true);
    expect(window.__noQuitLingoNativePdfBootstrap).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not initialize an abandoned document when injection later arrives", async () => {
    nativeBridge();
    const pending = waitForNativePdfBootstrap();
    window.dispatchEvent(new Event("pagehide"));
    Object.assign(window, { __noQuitLingoNativePdfBootstrap: {} });
    expect(await pending).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
