import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { PodcastDownloadedButton } from "./PodcastDownloadedButton";
import { PodcastDownloadTaskRow } from "./PodcastDownloadTaskRow";
vi.mock("../CachedImage", () => import("../../test/uncachedImageViewMock"));

describe("podcast download presentation", () => {
  it("uses the double check and keeps the remove-confirmation callback isolated from row playback", () => {
    const onRemove = vi.fn();
    const onPlay = vi.fn();
    const { container } = render(
      <div onClick={onPlay}>
        <PodcastDownloadedButton onClick={onRemove} />
      </div>,
    );
    fireEvent.click(
      screen.getByRole("button", { name: /Downloaded.*remove/i }),
    );
    expect(onRemove).toHaveBeenCalledOnce();
    expect(onPlay).not.toHaveBeenCalled();
    expect(
      container.querySelector("svg.lucide-check-check"),
    ).toBeInTheDocument();
    expect(
      container.querySelector("svg.lucide-cloud-off"),
    ).not.toBeInTheDocument();
  });

  it.each([
    [NaN, 0],
    [Infinity, 0],
    [-2, 0],
    [1.5, 100],
    [0.64, 64],
  ])("clamps progress %s to %s", (progress, expected) => {
    render(
      <PodcastDownloadTaskRow
        title="Episode"
        status="downloading"
        progress={progress}
        onRetry={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByRole("progressbar")).toHaveAttribute(
      "aria-valuenow",
      String(expected),
    );
    expect(
      screen.queryByRole("button", { name: /Retry/ }),
    ).not.toBeInTheDocument();
  });

  it("falls back from missing artwork and accepts a replacement thumbnail", async () => {
    const props = {
      title: "Episode",
      status: "error" as const,
      progress: 0.9,
      onRetry: vi.fn(),
      onCancel: vi.fn(),
    };
    const { container, rerender } = render(
      <PodcastDownloadTaskRow {...props} artworkUrl="/missing-cover.png" />,
    );
    await waitFor(() =>
      expect(container.querySelector("img")).toBeInTheDocument(),
    );
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).not.toBeInTheDocument();
    expect(container.querySelector(".lucide-headphones")).toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    rerender(
      <PodcastDownloadTaskRow {...props} artworkUrl="/replacement.png" />,
    );
    await waitFor(() =>
      expect(container.querySelector("img")).toHaveAttribute(
        "src",
        "/replacement.png",
      ),
    );
  });
});
