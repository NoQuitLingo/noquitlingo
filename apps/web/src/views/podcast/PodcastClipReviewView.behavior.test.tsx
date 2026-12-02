import { fireEvent, render, screen, within } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { expect, it, vi } from "vitest";
import PodcastClipReviewView from "./PodcastClipReviewView";
const model = vi.hoisted(() => ({
  use: vi.fn(),
  retry: vi.fn(),
  continueScope: vi.fn(),
}));

vi.mock("@lumoralingo/shared", async (original) => ({
  ...(await original<typeof import("@lumoralingo/shared")>()),
  usePodcastEpisodeReview: model.use,
}));
vi.mock("../../lib/webClientCache", () => ({ getWebClientCache: () => null }));
vi.mock("../../context/PodcastContext", () => ({
  usePodcast: () => ({ pause: vi.fn() }),
}));

function ReviewList() {
  const location = useLocation();
  return <main>{location.pathname + location.search}</main>;
}

it("replaces a queue-only URL with the Podcast Review list without mounting a player", async () => {
  render(
    <MemoryRouter initialEntries={["/review/podcast-clips?queue=due"]}>
      <Routes>
        <Route
          path="/review/podcast-clips"
          element={<PodcastClipReviewView />}
        />
        <Route path="/review" element={<ReviewList />} />
      </Routes>
    </MemoryRouter>,
  );
  expect(await screen.findByText("/review?category=podcast")).toBeTruthy();
  expect(model.use).not.toHaveBeenCalled();
});

it("retries the failed Clip read without offering that retry for a continuation failure", async () => {
  const idle = {
    items: [],
    hasMore: false,
    error: new Error("unavailable"),
    errorSource: "entries",
  };
  model.use.mockReturnValue({ data: idle, actions: { retry: model.retry } });
  const view = () => (
    <MemoryRouter initialEntries={["/review/podcast-clips?episode=42"]}>
      <Routes>
        <Route
          path="/review/podcast-clips"
          element={<PodcastClipReviewView />}
        />
      </Routes>
    </MemoryRouter>
  );
  const { rerender } = render(view());
  const failure = within(await screen.findByRole("alert"));
  const retry = failure.getByRole("button", { name: "Reload episode Clips" });
  fireEvent.click(retry);
  expect(model.retry).toHaveBeenCalledOnce();

  model.use.mockReturnValue({
    data: { ...idle, retrying: true },
    actions: { retry: model.retry },
  });
  rerender(view());
  expect(retry).toBeDisabled();
  expect(retry).toHaveAttribute("aria-busy", "true");

  model.use.mockReturnValue({
    data: {
      ...idle,
      errorSource: "continuation",
      completed: true,
      canContinueScope: true,
    },
    actions: {
      retry: model.retry,
      continueScope: model.continueScope.mockResolvedValue(undefined),
    },
  });
  rerender(view());
  expect(within(screen.getByRole("alert")).queryByRole("button")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  expect(model.continueScope).toHaveBeenCalledOnce();
});
