/** @vitest-environment jsdom */
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AudiobookExperiencePreview } from "./AudiobookExperiencePreview";

// Test the prototype's navigation controller without mounting the virtualized
// transcript. The actual shared header's navigation slot has its own UI test.
vi.mock("./AudiobookIntensivePreview", () => ({
  AudiobookIntensivePreview: ({
    chapter,
    onOpenChapters,
    onBack,
  }: {
    chapter: number;
    onOpenChapters: () => void;
    onBack: () => void;
  }) => (
    <section>
      <h2>Studying chapter {chapter}</h2>
      <button onClick={onOpenChapters}>Chapters</button>
      <button onClick={onBack}>Back to listening</button>
    </section>
  ),
}));
afterEach(cleanup);

describe("Audiobook design review interactions", () => {
  it("keeps subscription beside the book, with no screen-corner options menu", () => {
    render(<AudiobookExperiencePreview initialScreen="book" />);
    expect(
      screen.queryByRole("button", { name: "Book options" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    const subscription = within(screen.getByRole("main")).getByRole("button", {
      name: "Unsubscribe from audiobook",
    });
    expect(subscription).toHaveTextContent("Subscribed");
    expect(
      within(screen.getByRole("banner")).queryByRole("button", {
        name: /Unsubscribe/,
      }),
    ).not.toBeInTheDocument();
    const widthAnchor = subscription.querySelector(
      "[aria-hidden='true'].invisible",
    );
    expect(widthAnchor).toHaveTextContent("Subscribed");
    expect(subscription).toHaveClass("h-8");
    fireEvent.click(subscription);
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Confirm unsubscribe" })).toBe(
      subscription,
    );
    expect(subscription.querySelector("[aria-hidden='true'].invisible")).toBe(
      widthAnchor,
    );
    expect(subscription.querySelector(".absolute")).toHaveTextContent(
      /^Confirm$/,
    );
    expect(subscription).toHaveClass("h-8");
    expect(
      screen.getByRole("button", { name: "Cancel unsubscribe" }),
    ).toHaveClass("h-8");
    expect(screen.getByRole("status")).toHaveTextContent(
      "Downloads, progress, and learning history stay",
    );
  });

  it.each([
    [
      "downloads",
      "Remove downloads",
      "Confirm remove downloads",
      "Cancel remove downloads",
    ],
    [
      "book",
      "Unsubscribe from audiobook",
      "Confirm unsubscribe",
      "Cancel unsubscribe",
    ],
  ] as const)(
    "confirms inline on %s and supports cancel, Escape and focus-away",
    (initialScreen, action, confirm, cancel) => {
      render(<AudiobookExperiencePreview initialScreen={initialScreen} />);
      const original = screen.getByRole("button", { name: action });
      for (const exit of ["cancel", "escape", "blur"] as const) {
        fireEvent.click(original);
        expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
        expect(screen.getByRole("button", { name: confirm })).toBe(original);
        expect(original).toHaveAccessibleDescription(
          /Adventures of Huckleberry Finn/,
        );
        expect(original.parentElement).toHaveClass("relative");
        expect(screen.getByRole("status")).toHaveClass("absolute", "top-full");
        expect(screen.getByRole("button", { name: cancel })).toHaveClass(
          "absolute",
          "start-full",
        );
        expect(
          within(screen.getByRole("group", { name: "Chapter 1" })).getByRole(
            "img",
            { name: "Downloaded" },
          ),
        ).toBeVisible();
        if (exit === "cancel")
          fireEvent.click(screen.getByRole("button", { name: cancel }));
        else if (exit === "escape")
          fireEvent.keyDown(original, { key: "Escape" });
        else
          fireEvent.blur(original, {
            relatedTarget: screen.getByRole("button", { name: "Chapters" }),
          });
        expect(screen.getByRole("button", { name: action })).toBe(original);
        expect(
          screen.queryByRole("button", { name: confirm }),
        ).not.toBeInTheDocument();
      }
    },
  );

  it("removes local downloads only on the second click and resets after navigation", () => {
    render(<AudiobookExperiencePreview initialScreen="downloads" />);
    fireEvent.click(screen.getByRole("button", { name: "Remove downloads" }));
    fireEvent.click(screen.getByRole("button", { name: "Back to audiobook" }));
    fireEvent.click(screen.getByRole("button", { name: "Manage downloads" }));
    expect(
      screen.queryByRole("button", { name: "Confirm remove downloads" }),
    ).not.toBeInTheDocument();
    const remove = screen.getByRole("button", { name: "Remove downloads" });
    fireEvent.click(remove);
    expect(screen.getByText("3 of 43 chapters on this device")).toBeVisible();
    fireEvent.click(remove);
    expect(screen.getByText("0 of 43 chapters on this device")).toBeVisible();
    expect(remove).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "Back to audiobook" }));
    expect(
      screen.getByRole("button", { name: "Unsubscribe from audiobook" }),
    ).toHaveTextContent("Subscribed");
  });

  it("unsubscribes only on the second click and retains downloaded chapters", () => {
    render(<AudiobookExperiencePreview initialScreen="book" />);
    const subscription = screen.getByRole("button", {
      name: "Unsubscribe from audiobook",
    });
    fireEvent.click(subscription);
    expect(
      screen.getByRole("heading", { name: "Audiobook details" }),
    ).toBeVisible();
    fireEvent.click(subscription);
    expect(screen.getByText(/Not subscribed/)).toBeVisible();
    expect(screen.getByText(/3 chapters downloaded/)).toBeVisible();
    fireEvent.click(
      screen.getByRole("button", { name: "Open audiobook details" }),
    );
    expect(
      screen.getByRole("button", { name: "Subscribe to audiobook" }),
    ).toBeVisible();
    expect(
      within(screen.getByRole("group", { name: "Chapter 1" })).getByRole(
        "img",
        { name: "Downloaded" },
      ),
    ).toBeVisible();
  });

  it("gives every prototype action an icon or artwork and an accessible name", () => {
    for (const initialScreen of [
      "library",
      "book",
      "downloads",
      "subscribe",
    ] as const) {
      const view = render(
        <AudiobookExperiencePreview initialScreen={initialScreen} />,
      );
      for (const button of screen.getAllByRole("button")) {
        expect(button.querySelector("svg, img")).not.toBeNull();
        expect(button).toHaveAccessibleName();
      }
      view.unmount();
    }
  });

  it("uses the same local cover artwork in the library, player and book details", () => {
    render(<AudiobookExperiencePreview />);
    const name = "Adventures of Huckleberry Finn cover";
    const covers = screen.getAllByRole("img", { name });
    expect(covers).toHaveLength(2);
    const source = covers[0].getAttribute("src");
    expect(source).toContain("huckleberry-finn.jpg");
    expect(source).not.toMatch(/^https?:/);
    expect(covers[1]).toHaveAttribute("src", source);
    for (const cover of covers) {
      expect(cover).toHaveAttribute("width", "1400");
      expect(cover).toHaveAttribute("height", "1400");
      expect(cover).toHaveClass("object-contain");
    }
    fireEvent.click(
      screen.getByRole("button", { name: "Open audiobook details" }),
    );
    for (const cover of screen.getAllByRole("img", { name })) {
      expect(cover).toHaveAttribute("src", source);
    }
  });

  it("opens book details from the title instead of a redundant information action", () => {
    render(<AudiobookExperiencePreview />);
    const library = within(screen.getByRole("main"));
    expect(
      library.queryByRole("button", { name: "Book details" }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      library.getByRole("button", { name: "Adventures of Huckleberry Finn" }),
    );
    expect(
      screen.getByRole("heading", { name: "Audiobook details" }),
    ).toBeVisible();
  });

  it("keeps download states in fixed action columns and distinguishes transcript from study", () => {
    render(<AudiobookExperiencePreview initialSheet="chapters" />);
    const ready = within(screen.getByRole("group", { name: "Chapter 1" }));
    const missing = within(screen.getByRole("group", { name: "Chapter 4" }));
    const downloaded = ready.getByRole("img", { name: "Downloaded" });
    const download = missing.getByRole("button", {
      name: "Download chapter 4",
    });
    expect(downloaded.parentElement).toHaveClass("grid-cols-[2.25rem_12rem]");
    expect(download.parentElement).toHaveClass("grid-cols-[2.25rem_12rem]");
    expect(downloaded).toHaveClass("w-9", "h-9");
    expect(download).toHaveClass("w-9", "h-9");
    expect(
      ready
        .getByRole("button", { name: "Intensive Listening for chapter 1" })
        .querySelector(".lucide-headphones"),
    ).not.toBeNull();
    expect(
      missing
        .getByRole("button", { name: "Generate transcript for chapter 4" })
        .querySelector(".lucide-file-text"),
    ).not.toBeNull();
  });

  it("reuses the Podcast desktop layout, transport and inline speed stepper", () => {
    render(<AudiobookExperiencePreview />);
    const player = within(
      screen.getByRole("contentinfo", { name: "Audiobook player" }),
    );
    expect(player.getByTestId("desktop-podcast-player-bar")).toBeVisible();
    expect(player.queryByRole("combobox")).not.toBeInTheDocument();
    expect(
      player.queryByRole("button", { name: "Next chapter" }),
    ).not.toBeInTheDocument();
    const seek = player.getByRole("slider", { name: "Chapter position" });
    fireEvent.click(
      player.getByRole("button", { name: "Skip forward 5 seconds" }),
    );
    expect(seek).toHaveValue("277");
    fireEvent.click(
      player.getByRole("button", { name: "Playback speed: 1.0x" }),
    );
    for (let i = 0; i < 12; i++)
      fireEvent.click(
        player.getByRole("button", { name: "Increase playback speed" }),
      );
    expect(
      player.getByRole("button", { name: "Increase playback speed" }),
    ).toBeDisabled();
    expect(
      player.getByRole("button", { name: "Collapse speed control" }),
    ).toHaveTextContent("2.0x");
    fireEvent.click(
      player.getByRole("button", { name: "Decrease playback speed" }),
    );
    fireEvent.click(
      player.getByRole("button", { name: "Collapse speed control" }),
    );
    expect(
      player.getByRole("button", { name: "Playback speed: 1.9x" }),
    ).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(player.getByRole("button", { name: "Chapters" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Play chapter 2: Our Gang" }),
    );
    expect(player.getByText("2. Our Gang")).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(player.getByRole("button", { name: "Close player" }));
    expect(screen.queryByRole("contentinfo")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Continue listening" }));
    expect(
      screen.getByRole("contentinfo", { name: "Audiobook player" }),
    ).toBeVisible();
  });

  it("keeps download failures on their own rows and retries only that chapter", () => {
    render(
      <AudiobookExperiencePreview
        initialScreen="downloads"
        initialDownloadFailure
      />,
    );
    expect(
      screen.queryByText(/Some chapters couldn’t be downloaded/),
    ).not.toBeInTheDocument();
    const fourth = within(screen.getByRole("group", { name: "Chapter 4" }));
    const fifth = within(screen.getByRole("group", { name: "Chapter 5" }));
    expect(fourth.getByText("Download failed")).toBeVisible();
    fireEvent.click(
      fourth.getByRole("button", { name: "Retry download for chapter 4" }),
    );
    expect(fourth.getByText("Waiting to download")).toBeVisible();
    expect(fifth.getByText("Download failed")).toBeVisible();
    expect(
      screen.queryByRole("button", { name: /simulate/i }),
    ).not.toBeInTheDocument();
  });

  it("shows product transcription states without developer simulation actions", () => {
    const view = render(
      <AudiobookExperiencePreview
        initialTranscript="generating"
        initialSheet="chapters"
      />,
    );
    expect(
      screen.getByRole("button", { name: "Transcribing… for chapter 1" }),
    ).toBeDisabled();
    expect(
      screen.queryByRole("button", { name: /simulate/i }),
    ).not.toBeInTheDocument();
    view.unmount();
    render(
      <AudiobookExperiencePreview
        initialTranscript="mismatch"
        initialSheet="chapters"
      />,
    );
    expect(
      screen.queryByText(/Transcript needs updating/),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", {
        name: /Prepare matching audio|Update transcript/,
      }),
    ).not.toBeInTheDocument();
    fireEvent.click(
      screen.getByRole("button", { name: "Generate transcript for chapter 1" }),
    );
    expect(
      screen.getByRole("button", { name: "Transcribing… for chapter 1" }),
    ).toBeDisabled();
  });

  it("switches chapters inside Intensive without losing its return destination", () => {
    render(<AudiobookExperiencePreview initialScreen="downloads" />);
    fireEvent.click(
      screen.getByRole("button", { name: "Intensive Listening for chapter 1" }),
    );
    fireEvent.click(screen.getByRole("button", { name: "Chapters" }));
    fireEvent.click(
      screen.getByRole("button", { name: "Study chapter 2: Our Gang" }),
    );
    expect(
      screen.getByRole("heading", { name: "Studying chapter 2" }),
    ).toBeVisible();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Back to listening" }));
    expect(screen.getByRole("heading", { name: "Downloads" })).toBeVisible();
  });
});
