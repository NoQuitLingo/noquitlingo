import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { waitForNativePdfBootstrap } from "./nativePdfSession";

beforeEach(() => {
  vi.useFakeTimers();
  delete window.ReactNativeWebView;
  delete window.__lumoraNativePdfBootstrap;
});
afterEach(() => {
  vi.useRealTimers();
  delete window.ReactNativeWebView;
  delete window.__lumoraNativePdfBootstrap;
});

const nativeBridge = () => {
  window.ReactNativeWebView = { postMessage: vi.fn() };
};

describe("native PDF bootstrap rendezvous", () => {
  it("does not wait or poll for ordinary browser startup", async () => {
    expect(await waitForNativePdfBootstrap()).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([null, {}, { session: "invalid" }])(
    "passes a present bootstrap immediately to the existing validator (%j)",
    async (value) => {
      nativeBridge();
      Object.assign(window, { __lumoraNativePdfBootstrap: value });
      expect(await waitForNativePdfBootstrap()).toBe(true);
      expect(vi.getTimerCount()).toBe(0);
      expect(window.__lumoraNativePdfBootstrap).toBe(value);
    },
  );

  it("waits for late Android injection without consuming or copying credentials", async () => {
    nativeBridge();
    const completed = vi.fn();
    const pending = waitForNativePdfBootstrap().then(completed);
    await vi.advanceTimersByTimeAsync(64);
    expect(completed).not.toHaveBeenCalled();
    const value = { session: "validated later", accessToken: "fixture-only" };
    Object.assign(window, { __lumoraNativePdfBootstrap: value });
    await vi.advanceTimersByTimeAsync(16);
    await pending;
    expect(completed).toHaveBeenCalledExactlyOnceWith(true);
    expect(window.__lumoraNativePdfBootstrap).toBe(value);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("stops waiting at the deadline without inventing native admission", async () => {
    nativeBridge();
    const pending = waitForNativePdfBootstrap();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await pending).toBe(true);
    expect(window.__lumoraNativePdfBootstrap).toBeUndefined();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("does not initialize an abandoned document when injection later arrives", async () => {
    nativeBridge();
    const pending = waitForNativePdfBootstrap();
    window.dispatchEvent(new Event("pagehide"));
    Object.assign(window, { __lumoraNativePdfBootstrap: {} });
    expect(await pending).toBe(false);
    expect(vi.getTimerCount()).toBe(0);
  });
});
