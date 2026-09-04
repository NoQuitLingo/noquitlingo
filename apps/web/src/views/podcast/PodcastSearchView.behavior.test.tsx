import "@testing-library/jest-dom/vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  previewPodcast: vi.fn(),
  setSearchParams: vi.fn(),
}));

vi.mock("react-router-dom", () => ({
  useNavigate: () => mocks.navigate,
  useSearchParams: () => [new URLSearchParams(), mocks.setSearchParams],
}));

vi.mock("../../api/podcast", () => ({
  previewPodcast: mocks.previewPodcast,
}));

vi.mock("../../components/podcast/PodcastLayout", () => ({
  default: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));

vi.mock("../../components/podcast/PodcastChannelDiscovery", () => ({
  default: ({
    onFeedUrlSubmit,
  }: {
    onFeedUrlSubmit: (rssUrl: string) => Promise<void>;
  }) => (
    <button
      type="button"
      onClick={() =>
        void onFeedUrlSubmit("https://feeds.example.test/show.xml")
      }
    >
      Parse RSS feed
    </button>
  ),
}));

vi.mock("../../components/ui", () => ({
  useToast: () => ({ addToast: vi.fn() }),
}));

import PodcastSearchView from "./PodcastSearchView";

describe("PodcastSearchView RSS navigation", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.previewPodcast.mockResolvedValue({
      feed: { id: 42, title: "Direct Feed" },
      episodes: [],
      is_subscribed: false,
      total_episodes: 0,
    });
  });

  it("opens the parsed feed's episode detail route", async () => {
    render(<PodcastSearchView />);

    fireEvent.click(screen.getByRole("button", { name: "Parse RSS feed" }));

    await waitFor(() =>
      expect(mocks.previewPodcast).toHaveBeenCalledWith(
        "https://feeds.example.test/show.xml",
      ),
    );
    expect(mocks.navigate).toHaveBeenCalledWith("/podcast/feed/42", {
      state: { feedTitle: "Direct Feed" },
    });
  });
});
