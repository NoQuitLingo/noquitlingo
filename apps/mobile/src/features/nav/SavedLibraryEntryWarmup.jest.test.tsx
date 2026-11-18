import React from "react";
import { act, render, waitFor } from "@testing-library/react-native";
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
let mockFocused = true;
jest.mock("expo-router", () => ({ useIsFocused: () => mockFocused }));
jest.mock("../../utils/navHelpers", () => ({
  resolveAssetUrl: (uri?: string | null) => uri ?? undefined,
}));
jest.mock("../../utils/podcastFeedAccess", () => ({
  ...jest.requireActual("../../utils/podcastFeedAccess"),
  getPodcastFeedAccessCounts: jest.fn(async () => ({ "7": 5, "3": 1 })),
}));

beforeEach(() => {
  mockFocused = true;
  jest.mocked(restoreMobileCoverLease).mockReset().mockResolvedValue(undefined);
});

it("stops admitting further covers when Home blurs during a restoration", async () => {
  let finish!: () => void;
  const gate = new Promise<void>((resolve) => (finish = resolve));
  jest.mocked(restoreMobileCoverLease).mockReturnValue(gate);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const content = () => (
    <QueryClientProvider client={client}>
      <SavedLibraryEntryWarmup />
    </QueryClientProvider>
  );
  const view = render(content());
  try {
    await waitFor(() => expect(restoreMobileCoverLease).toHaveBeenCalled());
    mockFocused = false;
    view.rerender(content());
    await act(async () => finish());
    const calls = jest.mocked(restoreMobileCoverLease).mock.calls;
    expect(calls.every(([uri]) => uri === "https://covers.test/book-0")).toBe(
      true,
    );
    expect(calls.every(([, signal]) => signal.aborted)).toBe(true);
  } finally {
    view.unmount();
    client.clear();
  }
});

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
