import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  fetchMock,
  resolveApiUrlMock,
  sendBeaconMock,
  writeRendererLogMock,
} = vi.hoisted(() => ({
  fetchMock: vi.fn(async () => ({ ok: true })),
  resolveApiUrlMock: vi.fn(() => "http://203.0.113.10/api/logs"),
  sendBeaconMock: vi.fn(() => true),
  writeRendererLogMock: vi.fn(async () => true),
}));

vi.mock("./backendEndpoint", () => ({
  resolveApiUrl: resolveApiUrlMock,
}));

import { initLogBridge } from "./logBridge";

describe("logBridge", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resolveApiUrlMock.mockReturnValue("http://203.0.113.10/api/logs");
    fetchMock.mockResolvedValue({ ok: true });

    Object.defineProperty(globalThis, "window", {
      configurable: true,
      value: {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        location: {
          origin: "http://localhost:5173",
        },
        lumoraDesktop: undefined,
      },
    });
    Object.defineProperty(globalThis, "document", {
      configurable: true,
      value: {
        body: {},
      },
    });
    Object.defineProperty(globalThis, "MutationObserver", {
      configurable: true,
      value: class {
        observe() {}
        disconnect() {}
      },
    });
    Object.defineProperty(globalThis, "fetch", {
      configurable: true,
      value: fetchMock,
    });
    Object.defineProperty(globalThis, "navigator", {
      configurable: true,
      value: {
        sendBeacon: sendBeaconMock,
      },
    });
    delete (
      window as Window & {
        __LOG_BRIDGE_INITIALIZED__?: boolean;
      }
    ).__LOG_BRIDGE_INITIALIZED__;
  });

  it("skips remote log ingest outside loopback development", async () => {
    initLogBridge();
    await Promise.resolve();
    fetchMock.mockClear();
    sendBeaconMock.mockClear();

    console.error("remote log to production backend");
    await Promise.resolve();

    expect(sendBeaconMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("prefers desktop local logging when Electron bridge is available", async () => {
    window.lumoraDesktop = {
      writeRendererLog: writeRendererLogMock,
    };
    initLogBridge();
    await Promise.resolve();
    fetchMock.mockClear();
    sendBeaconMock.mockClear();
    writeRendererLogMock.mockClear();

    console.error("desktop renderer log");
    await vi.waitFor(() => expect(writeRendererLogMock).toHaveBeenCalledTimes(1));

    expect(writeRendererLogMock).toHaveBeenCalledWith(
      expect.objectContaining({
        level: "error",
        message: "desktop renderer log",
      }),
    );
    expect(sendBeaconMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("keeps beacon transport for loopback backends", async () => {
    resolveApiUrlMock.mockReturnValue("http://127.0.0.1:8000/api/logs");
    initLogBridge();
    await Promise.resolve();
    fetchMock.mockClear();
    sendBeaconMock.mockClear();

    console.error("loopback log");
    await Promise.resolve();

    expect(sendBeaconMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
