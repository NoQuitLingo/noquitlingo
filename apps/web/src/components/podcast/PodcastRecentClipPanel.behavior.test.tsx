import { fireEvent, render, screen, within } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import {
  buildEffectiveHighlightSets,
  type PodcastRecentTranscription,
} from "@noquitlingo/shared";
import { useHighlightState } from "../../hooks/useHighlightState";
import { PodcastRecentClipPanel } from "./PodcastRecentClipPanel";

const openLookup = vi.hoisted(() => vi.fn());

vi.mock("../../context/GlobalContext", () => ({
  useGlobalState: () => ({ state: { settings: {} } }),
}));
vi.mock("../../hooks/useAiPermissions", () => ({
  useAiFeaturePermission: () => ({ allowed: false }),
}));
vi.mock("../../hooks/useHighlightState", () => ({
  useHighlightState: vi.fn(),
}));
vi.mock("../../hooks/useWordExplainer", () => ({
  useWordExplainer: () => ({ openLookup }),
}));
vi.mock("../reading/WordInspector", () => ({
  default: () => null,
}));

it("paints shared highlights without preventing a Clip word lookup", () => {
  const transcript = "Resilient learners adapt.";
  const controller: PodcastRecentTranscription = {
    available: true,
    busy: false,
    clear: vi.fn(),
    transcribe: vi.fn(),
    state: {
      status: "ready",
      segment: {
        captureId: "test-clip",
        episodeId: 42,
        startSeconds: 10,
        endSeconds: 25,
        transcript,
        audio: {
          pcm_base64: "",
          encoding: "pcm_s16le",
          duration_seconds: 15,
          sample_rate_hz: 16_000,
          channels: 1,
        },
      },
    },
  };
  vi.mocked(useHighlightState).mockReturnValue(
    buildEffectiveHighlightSets({
      schema_version: 3,
      learning_language: "en",
      revision: "v3:test",
      generated_at: "2026-01-01T00:00:00.000Z",
      unfamiliar: { words: ["resilient"], phrases: [] },
      wordbook: { words: ["learners"], phrases: [] },
      mastered: { words: [], phrases: [] },
    }),
  );
  render(
    <PodcastRecentClipPanel controller={controller} title="Test episode" />,
  );

  const words = within(screen.getByTestId("podcast-recent-clip-transcript"));
  const study = words.getByRole("button", { name: "Resilient" });
  expect(study).toHaveClass("study-highlight-warm");
  expect(words.getByRole("button", { name: "learners" })).toHaveClass(
    "border-dotted",
  );
  expect(words.getByRole("button", { name: "adapt" })).not.toHaveAttribute(
    "data-lexical-highlight",
  );

  fireEvent.click(study);
  expect(openLookup).toHaveBeenCalledWith(
    expect.objectContaining({ text: "Resilient", sentence: transcript }),
  );
});
