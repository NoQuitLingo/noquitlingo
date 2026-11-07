import React from "react";
import { render, waitFor } from "@testing-library/react-native";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { SavedLibraryEntryWarmup } from "./SavedLibraryEntryWarmup";
import { restoreMobileCoverLease } from "../../lib/mobileCoverWarmup";

jest.mock("@lumoralingo/shared", () => ({
  useLibraryEntryWarmup: () => ({
    books: Array.from({ length: 12 }, (_, id) => ({
      artwork: { thumbnail_url: `https://covers.test/book-${id}` },
    })),
    feeds: Array.from({ length: 20 }, (_, id) => ({
      id,
      artwork: { thumbnail_url: `https://covers.test/feed-${id}` },
    })),
    recentlyPlayed: Array.from({ length: 20 }, (_, id) => ({
      episode: {
        id,
        title: "Episode",
        is_finished: id === 0,
        artwork: { thumbnail_url: `https://covers.test/recent-${id}` },
      },
      feed: { id, title: "Feed" },
    })),
  }),
}));
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => ({}),
}));
jest.mock("../../lib/useActiveMobilePersistenceScopeKey", () => ({
  useActiveMobilePersistenceScopeKey: () => "account",
}));
jest.mock("../../lib/mobileCoverWarmup", () => ({
  restoreMobileCoverLease: jest.fn(async () => undefined),
}));
jest.mock("expo-router", () => ({ useIsFocused: () => true }));
jest.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (uri?: string | null) => uri ?? undefined,
}));
jest.mock("../../utils/podcastFeedAccess", () => ({
  ...jest.requireActual("../../utils/podcastFeedAccess"),
  getPodcastFeedAccessCounts: jest.fn(async () => ({ "7": 5, "3": 1 })),
}));

it("restores only bounded entry artwork, in saved feed order, without native images or online fallback", async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <SavedLibraryEntryWarmup />
    </QueryClientProvider>,
  );
  try {
    await waitFor(() =>
      expect(restoreMobileCoverLease).toHaveBeenCalledWith(
        "https://covers.test/feed-1",
        expect.any(AbortSignal),
      ),
    );
    const calls = jest.mocked(restoreMobileCoverLease).mock.calls;
    const uris = [...new Set(calls.map(([uri]) => uri))];
    expect(uris.filter((uri) => uri.includes("/book-"))).toEqual(
      [0, 1, 2, 3].map((id) => `https://covers.test/book-${id}`),
    );
    expect(uris.filter((uri) => uri.includes("/feed-"))).toEqual([
      "https://covers.test/feed-7",
      "https://covers.test/feed-3",
      "https://covers.test/feed-0",
      "https://covers.test/feed-1",
    ]);
    const recent = uris.filter((uri) => uri.includes("/recent-"));
    expect(recent.length).toBeGreaterThan(0);
    expect(recent.length).toBeLessThanOrEqual(6);
    expect(recent).not.toContain("https://covers.test/recent-0");
    expect(uris.length).toBeLessThanOrEqual(14);
    for (const [, signal] of calls) expect(signal).toBeInstanceOf(AbortSignal);
    expect(view.toJSON()).toBeNull();
  } finally {
    view.unmount();
    client.clear();
  }
});
