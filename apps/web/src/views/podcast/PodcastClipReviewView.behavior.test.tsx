import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const review = vi.hoisted(() => ({
  epoch: 0,
  audio: vi.fn(),
  release: vi.fn(),
  load: vi.fn(),
  answer: vi.fn(),
  submitting: false,
  error: null as unknown,
  clip: {
    id: 4,
    asset_id: 2,
    asset_sha256: "a".repeat(64),
    asset_url: "/api/podcast-review/assets/2",
    title: "Saved Clip",
    source_title: "Saved show",
    transcript: "A saved phrase.",
    duration_seconds: 10,
  },
}));
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  getLocalPodcastClipAccess: () => ({ audio: review.audio }),
  authService: {
    captureRuntimeGuard() {
      const epoch = review.epoch;
      return () => epoch === review.epoch;
    },
    captureLocalAdmissionGuard() {
      const epoch = review.epoch;
      return () => epoch === review.epoch;
    },
  },
}));
vi.mock("@lumoralingo/shared", async (original) => ({
  ...(await original<typeof import("@lumoralingo/shared")>()),
  usePodcastReview: () => ({
    data: {
      currentItem: { id: 4, clip: { ...review.clip } },
      session: {
        id: "local:session",
        current_position: 0,
        total_count: 1,
        status: "active",
      },
      loading: false,
      error: review.error,
      submitting: review.submitting,
      completed: false,
    },
    actions: { load: review.load, answer: review.answer },
  }),
}));
vi.mock("../../api/auth", () => ({ authFetch: vi.fn() }));
vi.mock("../../utils/actionFailureReporting", () => ({
  reportWebActionFailure: vi.fn(),
  resolveWebActionFailure: (_error: unknown, fallback: unknown) => fallback,
}));
import PodcastClipReviewView from "./PodcastClipReviewView";

const page = () => (
  <MemoryRouter initialEntries={["/review/podcast?queue=new"]}>
    <PodcastClipReviewView />
  </MemoryRouter>
);
beforeEach(() => {
  review.epoch = 0;
  review.error = null;
  review.submitting = false;
  review.audio
    .mockReset()
    .mockResolvedValue({ uri: "blob:retained-clip", release: review.release });
  review.release.mockReset();
  review.answer.mockReset();
  review.load.mockReset();
  vi.spyOn(HTMLMediaElement.prototype, "pause").mockImplementation(
    () => undefined,
  );
  vi.spyOn(HTMLMediaElement.prototype, "load").mockImplementation(
    () => undefined,
  );
  vi.spyOn(HTMLMediaElement.prototype, "play").mockResolvedValue(undefined);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("Podcast Clip retained audio", () => {
  it("keeps the same lease through metadata projection updates and detaches before release", async () => {
    const view = render(page());
    const audio = view.container.querySelector("audio")!;
    await waitFor(() =>
      expect(audio.getAttribute("src")).toBe("blob:retained-clip"),
    );
    view.rerender(page());
    await act(async () => undefined);
    expect(review.audio).toHaveBeenCalledTimes(1);
    expect(review.release).not.toHaveBeenCalled();
    review.release.mockImplementation(() => {
      expect(audio.getAttribute("src")).toBeNull();
    });
    view.unmount();
    expect(review.release).toHaveBeenCalledTimes(1);
    expect(HTMLMediaElement.prototype.pause).toHaveBeenCalled();
  });

  it("retries rejected local audio without using the remote URL", async () => {
    review.audio.mockRejectedValueOnce(new Error("invalid-data"));
    const view = render(page());
    await screen.findByRole("button", { name: /^try again$/i });
    expect(
      view.container.querySelector("audio")?.getAttribute("src"),
    ).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^try again$/i }));
    await waitFor(() =>
      expect(view.container.querySelector("audio")?.getAttribute("src")).toBe(
        "blob:retained-clip",
      ),
    );
    expect(review.audio).toHaveBeenCalledTimes(2);
  });

  it("keeps assistance when an audio retry reacquires the same item", async () => {
    const view = render(page());
    const audio = view.container.querySelector("audio")!;
    await waitFor(() =>
      expect(audio.getAttribute("src")).toBe("blob:retained-clip"),
    );
    await userEvent.click(
      screen.getByRole("button", { name: /reveal transcript/i }),
    );
    fireEvent.error(audio);
    await userEvent.click(screen.getByRole("button", { name: /^try again$/i }));
    await waitFor(() => expect(review.audio).toHaveBeenCalledTimes(2));
    await userEvent.click(screen.getByRole("button", { name: "Understood" }));
    expect(review.answer).toHaveBeenCalledWith(
      "understood",
      expect.objectContaining({ transcript: true }),
    );
  });

  it("releases an obsolete lease when account admission changes during acquisition", async () => {
    let resolve!: (lease: { uri: string; release(): void }) => void;
    review.audio.mockReturnValue(
      new Promise((done) => {
        resolve = done;
      }),
    );
    const view = render(page());
    await waitFor(() => expect(review.audio).toHaveBeenCalledTimes(1));
    await act(async () => {
      review.epoch++;
      resolve({ uri: "blob:old-account", release: review.release });
    });
    expect(
      view.container.querySelector("audio")?.getAttribute("src"),
    ).toBeNull();
    expect(review.release).toHaveBeenCalledTimes(1);
    view.unmount();
    expect(review.release).toHaveBeenCalledTimes(1);
  });

  it("withdraws playback on a session error and sends an explicit load Retry", async () => {
    const view = render(page());
    await waitFor(() => expect(review.audio).toHaveBeenCalledTimes(1));
    review.error = new Error("restricted");
    view.rerender(page());
    await waitFor(() => expect(review.release).toHaveBeenCalledTimes(1));
    expect(view.container.querySelector("audio")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: /^try again$/i }));
    expect(review.load).toHaveBeenCalledWith(true);
  });

  it("disables both answer actions while saving", async () => {
    review.submitting = true;
    render(page());
    expect(screen.getByRole("button", { name: "Understood" })).toBeDisabled();
    expect(
      screen.getByRole("button", { name: "Still unclear" }),
    ).toBeDisabled();
    await act(async () => undefined);
  });
});
