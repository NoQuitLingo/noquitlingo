import { describe, expect, it } from "vitest";

import {
  getConfiguredDesktopProviderDomains,
  getDesktopProviderRuntimeCapability,
  isDesktopProviderConfigured,
} from "./providerCapabilities";

describe("provider capability helpers", () => {
  it("requires a non-disabled provider config with provider or endpoint", () => {
    expect(
      isDesktopProviderConfigured(
        {
          providerSettings: {
            ai: {
              mode: "disabled",
              endpointUrl: "http://127.0.0.1:11434",
            },
          },
        },
        "ai",
      ),
    ).toBe(false);

    expect(
      isDesktopProviderConfigured(
        {
          providerSettings: {
            ai: {
              mode: "local",
              endpointUrl: "http://127.0.0.1:11434",
              configured: true,
            },
          },
        },
        "ai",
      ),
    ).toBe(true);
  });

  it("uses only formal desktop provider settings for realtime captions", () => {
    expect(isDesktopProviderConfigured({}, "realtime_caption")).toBe(false);

    expect(
      isDesktopProviderConfigured(
        {
          providerSettings: {
            realtime_caption: {
              mode: "local",
              provider: "voxtral",
              endpointUrl: "ws://127.0.0.1:8001/v1/realtime",
              configured: true,
            },
          },
        },
        "realtime_caption",
      ),
    ).toBe(true);
  });

  it("supports legacy transcription endpoint settings while the desktop snapshot migrates", () => {
    const settings = {
      transcriptionRemoteUrl: "http://127.0.0.1:9000/api/transcribe",
      providerSettings: {
        voice: {
          mode: "remote" as const,
          provider: "elevenlabs",
          configured: true,
        },
      },
    };

    expect(getConfiguredDesktopProviderDomains(settings)).toEqual([
      "voice",
      "transcription",
    ]);
  });

  it("describes provider runtime network and off-device behavior", () => {
    expect(
      getDesktopProviderRuntimeCapability(
        {
          providerSettings: {
            ai: {
              mode: "local",
              provider: "ollama",
              endpointUrl: "http://127.0.0.1:11434",
              configured: true,
            },
          },
        },
        "ai",
      ),
    ).toMatchObject({
      domain: "ai",
      mode: "local",
      configured: true,
      requiresNetwork: false,
      sendsContentOffDevice: false,
    });

    expect(
      getDesktopProviderRuntimeCapability(
        {
          providerSettings: {
            ocr: {
              mode: "remote",
              provider: "custom-ocr",
              endpointUrl: "https://ocr.example.test",
              configured: true,
            },
          },
        },
        "ocr",
      ),
    ).toMatchObject({
      domain: "ocr",
      mode: "remote",
      configured: true,
      requiresNetwork: true,
      sendsContentOffDevice: true,
    });
  });

  it("maps legacy transcription settings into runtime capability status", () => {
    expect(
      getDesktopProviderRuntimeCapability(
        { transcriptionRemoteUrl: "http://127.0.0.1:9000/api/transcribe" },
        "transcription",
      ),
    ).toMatchObject({
      domain: "transcription",
      mode: "remote",
      configured: true,
      requiresNetwork: true,
      sendsContentOffDevice: true,
    });
  });
});
