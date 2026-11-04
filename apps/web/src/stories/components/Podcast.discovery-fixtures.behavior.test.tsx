import { composeStories } from "@storybook/react-vite";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

import * as stories from "./Podcast.stories";

vi.mock(
  "../../components/CachedImage",
  () => import("../../test/uncachedImageViewMock"),
);

const {
  ChannelDiscoveryTrendingLoading,
  ChannelDiscoverySearchEmpty,
  ChannelDiscoveryLoadFailure,
  ChannelDiscoveryCategoriesFailure,
  ChannelDiscoveryFeedOpening,
  ChannelDiscoveryFeedFailure,
  ChannelDiscoverySubscribing,
  ChannelDiscoverySubscriptionFailure,
  ChannelDiscoveryPreviewFailure,
  ChannelDiscoverySubscribed,
  ChannelDiscoverySearchResults,
} = composeStories(stories);

const notifications = () =>
  within(screen.getByRole("region", { name: "Notifications" }));
const recover = () =>
  fireEvent.click(
    screen.getByRole("button", { name: "Enable local recovery" }),
  );
const submit = () =>
  fireEvent.click(
    screen.getByRole("button", { name: "Search or open podcast" }),
  );

afterEach(() => vi.useRealTimers());

describe("podcast discovery story lifecycle", () => {
  it("holds delayed loading until local recovery and resets per mount", async () => {
    render(<ChannelDiscoveryTrendingLoading />);
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Searching podcasts…",
    );
    vi.useFakeTimers();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(screen.getByRole("status")).toHaveTextContent("Searching podcasts…");
    vi.useRealTimers();
    recover();
    expect(await screen.findByText("Clear Speech Daily")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Reset preview" }));
    expect(await screen.findByRole("status")).toHaveTextContent(
      "Searching podcasts…",
    );
  });

  it("keeps an empty query result until a deliberate recovered search", async () => {
    render(<ChannelDiscoverySearchEmpty />);
    expect(
      await screen.findByText("No results found for “speech”"),
    ).toBeInTheDocument();
    recover();
    expect(
      screen.getByText("No results found for “speech”"),
    ).toBeInTheDocument();
    submit();
    expect(await screen.findByText("Clear Speech Daily")).toBeInTheDocument();
  });

  it("dismisses, replays and locally recovers a rejected read", async () => {
    render(<ChannelDiscoveryLoadFailure />);
    const notice = await notifications().findByRole("alert");
    expect(notice).toHaveTextContent("We couldn't load podcasts. Try again.");
    vi.useFakeTimers();
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(notifications().getByRole("alert")).toBeInTheDocument();
    fireEvent.click(
      within(notice).getByRole("button", { name: "Dismiss notification" }),
    );
    await act(() => vi.advanceTimersByTimeAsync(300));
    expect(notifications().queryByRole("alert")).not.toBeInTheDocument();
    vi.useRealTimers();
    fireEvent.click(screen.getByRole("button", { name: "Replay feedback" }));
    expect(await notifications().findByRole("alert")).toHaveTextContent(
      "We couldn't load podcasts.",
    );
    recover();
    submit();
    expect(await screen.findByText("Clear Speech Daily")).toBeInTheDocument();
    // The toast's real action resets both the controller and the notification host.
    fireEvent.click(
      notifications().getByRole("button", { name: "Reset preview" }),
    );
    expect(await notifications().findByRole("alert")).toHaveTextContent(
      "We couldn't load podcasts.",
    );
    expect(screen.queryByText("Clear Speech Daily")).not.toBeInTheDocument();
  });

  it("can reload failed categories without touching the shared API", async () => {
    render(<ChannelDiscoveryCategoriesFailure />);
    expect(await notifications().findByRole("alert")).toHaveTextContent(
      "We couldn't load podcast categories.",
    );
    expect(
      screen.queryByRole("button", { name: "Education" }),
    ).not.toBeInTheDocument();
    recover();
    expect(
      await screen.findByRole("button", { name: "Education" }),
    ).toBeInTheDocument();
  });

  it.each([
    ["feed opening", ChannelDiscoveryFeedOpening],
    ["feed failure", ChannelDiscoveryFeedFailure],
    ["subscription busy", ChannelDiscoverySubscribing],
    ["subscription failure", ChannelDiscoverySubscriptionFailure],
    ["preview failure", ChannelDiscoveryPreviewFailure],
  ])("executes the %s story play and recovers locally", async (name, Story) => {
    const view = render(<Story />);
    await Story.play!({ canvasElement: view.container });
    // Each play asserts the actual busy/feedback phase before returning.
    if (name === "subscription busy" || name === "subscription failure") {
      const subscribe = screen.getByRole("button", {
        name: "Subscribe to Clear Speech Daily",
      });
      if (name === "subscription busy") expect(subscribe).toBeDisabled();
      else expect(subscribe).toBeEnabled();
      recover();
      if (name === "subscription failure") fireEvent.click(subscribe);
      expect(
        await screen.findByRole("button", {
          name: "Subscribed to Clear Speech Daily",
        }),
      ).toBeDisabled();
    } else if (name.startsWith("feed")) {
      recover();
      if (name === "feed failure") submit();
      await waitFor(() =>
        expect(
          screen.getByRole("button", { name: "Search or open podcast" }),
        ).toBeEnabled(),
      );
      expect(
        await screen.findByText("Press search to open this podcast feed."),
      ).toBeInTheDocument();
    } else {
      fireEvent.click(
        notifications().getByRole("button", { name: "Dismiss notification" }),
      );
      await waitFor(() =>
        expect(notifications().queryByRole("alert")).not.toBeInTheDocument(),
      );
      recover();
      fireEvent.click(screen.getByText("Clear Speech Daily"));
      await act(async () => {});
      expect(notifications().queryByRole("alert")).not.toBeInTheDocument();
    }
  });

  it("shows the subscribed fixture without changing the normal search results", async () => {
    const view = render(<ChannelDiscoverySubscribed />);
    expect(
      await screen.findByRole("button", {
        name: "Subscribed to Slow News, Real Phrases",
      }),
    ).toBeDisabled();
    view.unmount();
    render(<ChannelDiscoverySearchResults />);
    expect(
      await screen.findByRole("button", {
        name: "Subscribe to Clear Speech Daily",
      }),
    ).toBeEnabled();
    expect(
      screen.queryByText("Slow News, Real Phrases"),
    ).not.toBeInTheDocument();
  });
});
