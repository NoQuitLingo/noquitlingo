import { render, screen } from "@testing-library/react";
import { MemoryRouter, Route, Routes, useLocation } from "react-router-dom";
import { expect, it, vi } from "vitest";
import PodcastClipReviewView from "./PodcastClipReviewView";
import { PodcastEpisodeReviewWorkspace } from "./PodcastEpisodeReviewWorkspace";

vi.mock("./PodcastEpisodeReviewWorkspace", () => ({
  PodcastEpisodeReviewWorkspace: vi.fn(() => null),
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
  expect(PodcastEpisodeReviewWorkspace).not.toHaveBeenCalled();
});
