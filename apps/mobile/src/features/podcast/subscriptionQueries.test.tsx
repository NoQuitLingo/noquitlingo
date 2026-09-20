import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  podcastSubscriptionsResource,
  podcastRecentResource,
} from "@lumoralingo/shared/client-cache";
import { authFetch } from "@lumoralingo/api";
import { useMobilePodcastSubscriptions } from "./subscriptionQueries";
import { useMobilePodcastRecentlyPlayed } from "./recentlyPlayedQueries";
import { useMobileNavCollectionSourcesQuery } from "../nav/queries";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  cache: null as unknown as ClientReadCache,
}));
vi.mock("@lumoralingo/api", async (original) => ({
  ...(await original<typeof import("@lumoralingo/api")>()),
  authFetch: mocks.request,
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mocks.cache,
}));
vi.mock("@lumoralingo/i18n/react", () => ({
  useI18n: () => ({ locale: "en-US" }),
}));
globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let renderer: ReactTestRenderer | undefined;
let client: QueryClient;
let subscriptions: ReturnType<typeof useMobilePodcastSubscriptions>;
let collection: ReturnType<typeof useMobileNavCollectionSourcesQuery>;
const feed = (title: string) => [
  { id: 7, title, rss_url: "https://feed.test/rss" },
];
async function flush() {
  await act(async () => {
    for (let i = 0; i < 10; i++) await vi.advanceTimersByTimeAsync(1);
  });
}
async function mount() {
  function View() {
    subscriptions = useMobilePodcastSubscriptions({ scopeKey: "ui-scope" });
    collection = useMobileNavCollectionSourcesQuery("ui-scope", "podcast");
    return <>{subscriptions.feeds[0]?.title ?? "empty"}</>;
  }
  await act(async () => {
    renderer = create(
      <QueryClientProvider client={client}>
        <View />
      </QueryClientProvider>,
    );
  });
  await flush();
}
beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  mocks.request
    .mockReset()
    .mockImplementation(async () => Response.json(feed("saved")));
  mocks.cache = new ClientReadCache(createMemoryCacheStorage());
  mocks.cache.setScope("account-a");
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
});
afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  client.clear();
  mocks.cache.dispose();
  vi.useRealTimers();
});

describe("mobile subscription and navigation cache consumers", () => {
  it("shows retained Continue Listening immediately on reopen and during a failed refresh", async () => {
    const saved = [
      {
        episode: {
          id: 42,
          title: "Continue episode",
          duration_seconds: 600,
          position_seconds: 120,
        },
        feed: { id: 7, title: "Show" },
      },
    ];
    mocks.request.mockResolvedValue(Response.json(saved));
    await mocks.cache.read(podcastRecentResource(authFetch, "en-US"));
    let recent!: ReturnType<typeof useMobilePodcastRecentlyPlayed>;
    const paints: Array<string | undefined> = [];
    function Recent() {
      recent = useMobilePodcastRecentlyPlayed("ui-scope");
      paints.push(recent.data?.[0]?.episode.title);
      return null;
    }
    const open = async () => {
      await act(async () => {
        renderer = create(
          <QueryClientProvider client={client}>
            <Recent />
          </QueryClientProvider>,
        );
      });
      await flush();
    };
    await open();
    expect(recent.data?.[0].episode.title).toBe("Continue episode");
    await act(async () => renderer?.unmount());
    await vi.advanceTimersByTimeAsync(6_000);
    mocks.request.mockRejectedValue(new TypeError("offline"));
    paints.length = 0;
    await open();
    expect(paints[0]).toBe("Continue episode");
    expect(paints.every((title) => title === "Continue episode")).toBe(true);
    expect(recent.isLoading).toBe(false);
    await act(async () => mocks.cache.setScope("account-b"));
    await flush();
    expect(recent.data).toBeUndefined();
  });

  it("restores both views before a single coalesced background request finishes", async () => {
    await mocks.cache.read(podcastSubscriptionsResource(authFetch, "en-US"));
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    let resolve!: (response: Response) => void;
    mocks.request.mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );
    await mount();
    expect(subscriptions.feeds[0].title).toBe("saved");
    expect(collection.data?.podcastFeeds[0].title).toBe("saved");
    expect(subscriptions.isLoading).toBe(false);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    resolve(Response.json(feed("fresh")));
    await flush();
    expect(subscriptions.feeds[0].title).toBe("fresh");
    expect(collection.data?.podcastFeeds[0].title).toBe("fresh");
  });

  it("clears both views on permission denial without a refresh loop", async () => {
    await mocks.cache.read(podcastSubscriptionsResource(authFetch, "en-US"));
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    mocks.request.mockResolvedValueOnce(Response.json({}, { status: 403 }));
    await mount();
    expect(subscriptions.feeds).toEqual([]);
    expect(subscriptions.hasError).toBe(true);
    expect(collection.data).toBeUndefined();
    expect(mocks.request).toHaveBeenCalledTimes(2);
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(2);
  });

  it("does not expose the previous account while the new account is loading", async () => {
    await mocks.cache.read(podcastSubscriptionsResource(authFetch, "en-US"));
    await mount();
    mocks.request.mockReturnValue(new Promise<Response>(() => undefined));
    await act(async () => mocks.cache.setScope("account-b"));
    await flush();
    expect(subscriptions.feeds).toEqual([]);
    expect(collection.data).toBeUndefined();
  });
});
