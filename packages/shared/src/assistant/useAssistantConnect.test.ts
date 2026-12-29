// @vitest-environment jsdom
import { cleanup, renderHook } from "@testing-library/react";
import type {
  ClientCapabilities,
  LiveAssistantModelId,
} from "@noquitlingo/api";
import { afterEach, expect, it, vi } from "vitest";
import * as policy from "../client-policy/runtime";
import { useAssistantConnect } from "./lab";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

it("requires a mic gesture for a voice-only model without silently enabling capture", () => {
  const caps: ClientCapabilities = {
    schema_version: 1,
    backend_version: null,
    features: {
      live_assistant: {
        state: "available",
        surface: "api",
        models: [
          { id: "gemini-4-live", name: "Gemini 4", provider: "gemini" },
          {
            id: "gemini-live-duplex-1",
            name: "Gemini Live Duplex",
            provider: "gemini",
            supports_text: false,
          },
        ],
      },
    },
  };
  vi.spyOn(policy, "useClientCapabilities").mockReturnValue(caps);
  vi.spyOn(policy, "getClientCapabilitiesSnapshot").mockReturnValue(caps);
  const start = vi.fn();
  const { result, rerender } = renderHook(
    (savedModel: LiveAssistantModelId) =>
      useAssistantConnect({ start }, { enabled: true, savedModel }, vi.fn()),
    { initialProps: "gemini-live-duplex-1" as LiveAssistantModelId },
  );
  expect(result.current.supportsText).toBe(false);
  result.current.start();
  expect(start).not.toHaveBeenCalled();
  result.current.start(true);
  expect(start).toHaveBeenCalledWith(
    expect.objectContaining({
      modelId: "gemini-live-duplex-1",
      withMicrophone: true,
    }),
  );
  rerender("gemini-4-live");
  expect(result.current.supportsText).toBe(true);
  result.current.start();
  expect(start).toHaveBeenLastCalledWith(
    expect.objectContaining({
      modelId: "gemini-4-live",
      withMicrophone: false,
    }),
  );
});
