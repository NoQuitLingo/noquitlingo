import type { ComponentType } from "react";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  AudiobookUploading,
  PartialSuccess,
  UnsupportedFileSelection,
} from "./ContentUpload.stories";

function renderStory(story: { render?: unknown }) {
  // These fixture renders have no args or Storybook context dependencies.
  const Preview = story.render as ComponentType;
  return render(<Preview />);
}

describe("Web upload story lifecycle", () => {
  it("pauses, resumes, cancels and dismisses locally, then restores the starting snapshot", () => {
    renderStory(AudiobookUploading);
    fireEvent.click(screen.getByRole("button", { name: "Pause" }));
    expect(screen.getByTestId("content-upload-progress")).toHaveTextContent(
      "Paused",
    );
    fireEvent.click(screen.getByRole("button", { name: "Resume" }));
    expect(screen.getByTestId("content-upload-progress")).toHaveTextContent(
      "Uploading",
    );
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(screen.getByTestId("content-upload-progress")).toHaveTextContent(
      "Canceled",
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss upload status" }),
    );
    expect(screen.queryByTestId("content-upload-progress")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Reset example" }));
    expect(screen.getByTestId("content-upload-progress")).toHaveTextContent(
      "Uploading",
    );
    expect(screen.getByRole("button", { name: "Cancel" })).toBeEnabled();
  });

  it("recovers the displayed failures without changing the initial partial-success snapshot", () => {
    renderStory(PartialSuccess);
    fireEvent.click(screen.getByRole("button", { name: "Try again" }));
    expect(screen.getByTestId("content-upload-progress")).toHaveTextContent(
      "Removed By Administrator.azw",
    );
    fireEvent.click(screen.getByRole("button", { name: "Try another file" }));
    expect(screen.getByTestId("content-upload-progress")).toHaveTextContent(
      "Files added",
    );
    fireEvent.click(screen.getByRole("button", { name: "Reset example" }));
    expect(screen.getByTestId("content-upload-progress")).toHaveTextContent(
      "Damaged Reference.pdf",
    );
    expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  });

  it("unmounts the unsupported notice on dismissal and replays it locally", () => {
    renderStory(UnsupportedFileSelection);
    expect(screen.getByTestId("content-upload-unsupported")).toBeVisible();
    fireEvent.click(
      screen.getByRole("button", { name: "Dismiss upload status" }),
    );
    expect(screen.queryByTestId("content-upload-unsupported")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Replay notice" }));
    expect(screen.getByTestId("content-upload-unsupported")).toBeVisible();
    fireEvent.click(
      within(screen.getByTestId("content-upload-unsupported")).getByRole(
        "button",
        { name: "Add files" },
      ),
    );
    expect(screen.queryByTestId("content-upload-unsupported")).toBeNull();
  });
});
