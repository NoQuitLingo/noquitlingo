import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

const ttsMocks = vi.hoisted(() => ({
  play: vi.fn(),
  stop: vi.fn(),
}));

vi.mock("../../utils/ttsAudio", () => ({
  TtsPlaybackSession: class {
    play = ttsMocks.play;
    stop = ttsMocks.stop;
  },
}));

import ContextCard from "./ContextCard";

describe("ContextCard recovery", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    ttsMocks.play.mockReset();
    ttsMocks.stop.mockReset();
  });

  it("hides a raw source path and shows safe retryable audio copy", async () => {
    const user = userEvent.setup();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    ttsMocks.play.mockRejectedValueOnce(
      new Error("GET C:\\private\\audio.mp3?token=secret failed"),
    );

    render(
      <ContextCard
        id={1}
        word="opaque"
        text_content="The rule was opaque."
        source="C:\\private\\dictionary.mdx?token=secret"
      />,
    );

    expect(screen.getByText("Source")).toBeVisible();
    expect(screen.queryByText(/private|token=secret/i)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Listen" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't play this audio. Try again.",
    );
    expect(screen.queryByText(/private|token=secret/i)).toBeNull();
  });
});
