import React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  podcastRecentResource,
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import { authFetch, authService, publishApiMutation } from "@noquitlingo/api";
import { usePodcastMutations } from "@noquitlingo/shared";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../test/localDataFixture";
import { podcastSubscriptionsLocalResource } from "../../../../../packages/shared/src/localData/features/podcast";
import { snapshotLocalResource } from "../../../../../packages/shared/src/localData/snapshot";

let business: MobileLocalFixture;
let cacheStorage: ReturnType<typeof createMemoryCacheStorage>;
async function prepareSubscriptions() {
  const resource = podcastSubscriptionsLocalResource(authFetch);
  await business.runtime.synchronize(resource, true);
  expect(
    (
      await (
        await business.runtime.context()
      ).checkpoint("podcast:subscriptions")
    )?.coverage,
  ).toBe("complete");
  mocks.cache.dispose();
  mocks.cache = new ClientReadCache(cacheStorage);
  mocks.cache.setScope(createCacheScope("https://backend.test", "account-a"));
  await business.reopen(mocks.cache);
  expect(
    (await resource.read(await business.runtime.context())).data?.[0].title,
  ).toBe("saved");
  business.runtime.setAvailable(true);
}

import { useMobilePodcastRecentlyPlayed } from "./recentlyPlayedQueries";
import { useMobilePodcastSubscriptions } from "./subscriptionQueries";

const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  cache: null as unknown as ClientReadCache,
}));
vi.mock("@noquitlingo/api", async (original) => ({
  ...(await original<typeof import("@noquitlingo/api")>()),
  authFetch: mocks.request,
}));
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mocks.cache,
}));
vi.mock("@noquitlingo/i18n/react", () => ({
  useI18n: () => ({ locale: "en-US" }),
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
let renderer: ReactTestRenderer | undefined;
let client: QueryClient;
let subscriptions: ReturnType<typeof useMobilePodcastSubscriptions>;
let unsubscribe: ReturnType<typeof usePodcastMutations>["unsubscribe"];
const feed = (title: string) => [
  { id: 7, title, rss_url: "https://feed.test/rss" },
];

async function flush() {
  await act(async () => {
    for (let index = 0; index < 10; index += 1) {
      await vi.advanceTimersByTimeAsync(1);
    }
  });
}

async function mountSubscriptions(synchronize?: boolean) {
  function View() {
    subscriptions = useMobilePodcastSubscriptions({
      scopeKey: "ui-scope",
      synchronize,
    });
    unsubscribe = usePodcastMutations({ scopeKey: "ui-scope" }).unsubscribe;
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

beforeEach(async () => {
  vi.useFakeTimers();
  vi.setSystemTime(1_000_000);
  mocks.request
    .mockReset()
    .mockImplementation(async () => Response.json(feed("saved")));
  cacheStorage = createMemoryCacheStorage();
  mocks.cache = new ClientReadCache(cacheStorage);
  mocks.cache.setScope(createCacheScope("https://backend.test", "account-a"));
  business = await createMobileLocalFixture(mocks.cache);
  business.runtime.setAvailable(true);
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, gcTime: Infinity } },
  });
});

afterEach(async () => {
  await act(async () => renderer?.unmount());
  renderer = undefined;
  client.clear();
  business.dispose();
  mocks.cache.dispose();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("mobile podcast domain cache consumers", () => {
  it("shows retained Continue Listening immediately during a failed refresh", async () => {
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
    await business.runtime.synchronize(
      snapshotLocalResource(
        "podcast",
        podcastRecentResource(authFetch, "en-US"),
      ),
      true,
    );
    let recent!: ReturnType<typeof useMobilePodcastRecentlyPlayed>;
    const paints: Array<string | undefined> = [];
    function Recent() {
      recent = useMobilePodcastRecentlyPlayed("ui-scope");
      paints.push(recent.data?.[0]?.episode.title);
      return null;
    }
    await act(async () => {
      renderer = create(
        <QueryClientProvider client={client}>
          <Recent />
        </QueryClientProvider>,
      );
    });
    await flush();
    expect(recent.data?.[0].episode.title).toBe("Continue episode");
    await act(async () => renderer?.unmount());
    await vi.advanceTimersByTimeAsync(6_000);
    mocks.request.mockRejectedValue(new TypeError("offline"));
    paints.length = 0;
    await act(async () => {
      renderer = create(
        <QueryClientProvider client={client}>
          <Recent />
        </QueryClientProvider>,
      );
    });
    await flush();
    expect(paints[0]).toBe("Continue episode");
    expect(paints.every((title) => title === "Continue episode")).toBe(true);
    expect(recent.isLoading).toBe(false);
  });

  it("does not report a refresh failure while saved subscriptions are still restoring", async () => {
    await prepareSubscriptions();
    let release!: () => void;
    const restoration = new Promise<void>((resolve) => {
      release = resolve;
    });
    const checkpointIdPage = business.storage.checkpointIdPage!.bind(
      business.storage,
    );
    vi.spyOn(business.storage, "checkpointIdPage").mockImplementation(
      async (scope, options, signal) => {
        await restoration;
        return checkpointIdPage(scope, options, signal);
      },
    );
    mocks.request.mockRejectedValue(new TypeError("offline"));
    try {
      await mountSubscriptions();
      expect(business.runtime.refreshState("podcast:subscriptions")).toBe(
        "failed",
      );
      expect(subscriptions.isLoading).toBe(true);
      expect(subscriptions.hasError).toBe(false);
      await act(async () => release());
      await flush();
      expect(subscriptions.feeds[0]?.title).toBe("saved");
      expect(subscriptions.isLoading).toBe(false);
    } finally {
      release();
    }
  });

  it("restores subscriptions before a background refresh finishes", async () => {
    await prepareSubscriptions();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    let resolve!: (response: Response) => void;
    mocks.request.mockImplementationOnce(
      () =>
        new Promise<Response>((done) => {
          resolve = done;
        }),
    );

    await mountSubscriptions();
    expect(subscriptions.feeds[0].title).toBe("saved");
    expect(subscriptions.isLoading).toBe(false);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    resolve(Response.json(feed("fresh")));
    await flush();
    expect(subscriptions.feeds[0].title).toBe("fresh");
  });

  it("awaits committed removal and ignores a subscription list fetched before DELETE", async () => {
    await prepareSubscriptions();
    await mountSubscriptions(false);
    vi.spyOn(authService, "getSessionScope").mockReturnValue(
      mocks.cache.getScope(),
    );
    const deleteRequest = vi
      .spyOn(authService, "authFetch")
      .mockResolvedValue(Response.json({ status: "unsubscribed" }));
    const older = Promise.withResolvers<Response>();
    const refresh = Promise.withResolvers<Response>();
    mocks.request
      .mockReset()
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(refresh.promise);

    const resource = podcastSubscriptionsLocalResource(authFetch);
    const inFlight = business.runtime.synchronize(resource, true);
    const commit = Promise.withResolvers<void>();
    const storage = business.storage;
    const apply = storage.apply.bind(storage);
    vi.spyOn(storage, "apply").mockImplementationOnce(async (...args) => {
      await commit.promise;
      return apply(...args);
    });
    let acknowledged = false;
    const removal = unsubscribe(7, "saved").then(() => {
      acknowledged = true;
    });
    try {
      await flush();
      expect(deleteRequest).toHaveBeenCalledWith("/api/podcast/feed/7", {
        method: "DELETE",
      });
      expect(acknowledged).toBe(false);
      expect(subscriptions.feeds[0]?.title).toBe("saved");

      await act(async () => {
        commit.resolve();
        await removal;
      });
      await flush();
      expect(subscriptions.hasLoaded).toBe(true);
      expect(subscriptions.feeds).toEqual([]);

      await act(async () => {
        older.resolve(Response.json(feed("pre-DELETE snapshot")));
        await inFlight;
      });
      await flush();
      expect(mocks.request).toHaveBeenCalledTimes(2);
      expect(subscriptions.feeds).toEqual([]);

      await act(async () => renderer?.unmount());
      mocks.cache.dispose();
      mocks.cache = new ClientReadCache(cacheStorage);
      mocks.cache.setScope(
        createCacheScope("https://backend.test", "account-a"),
      );
      await business.reopen(mocks.cache);
      await mountSubscriptions(false);
      expect(subscriptions.hasLoaded).toBe(true);
      expect(subscriptions.feeds).toEqual([]);
      expect(mocks.request).toHaveBeenCalledTimes(2);
    } finally {
      commit.resolve();
      older.resolve(Response.json([]));
      refresh.resolve(Response.json([]));
    }
  });

  it("reconciles an accepted DELETE after a local write failure", async () => {
    await prepareSubscriptions();
    await mountSubscriptions(false);
    vi.spyOn(authService, "getSessionScope").mockReturnValue(
      mocks.cache.getScope(),
    );
    vi.spyOn(authService, "authFetch").mockResolvedValue(
      Response.json({ status: "unsubscribed" }),
    );
    vi.spyOn(business.storage, "apply").mockRejectedValueOnce(
      new Error("local write failed"),
    );
    const earlier = Promise.withResolvers<Response>();
    mocks.request
      .mockReset()
      .mockReturnValueOnce(earlier.promise)
      .mockResolvedValueOnce(Response.json([]));
    const resource = podcastSubscriptionsLocalResource(authFetch);
    const stale = business.runtime
      .synchronize(resource, true)
      .catch(() => undefined);
    await act(async () => {
      await expect(unsubscribe(7)).resolves.toEqual({ status: "unsubscribed" });
    });
    expect(subscriptions.feeds.map((feed) => feed.id)).toEqual([7]);
    await act(async () => {
      earlier.reject(new Error("earlier read failed"));
      await stale;
    });
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(subscriptions.feeds).toEqual([]);
  });

  it("removes an acknowledged subscription after pending local admission", async () => {
    await prepareSubscriptions();
    await mountSubscriptions(false);
    const scope = mocks.cache.getScope()!;
    const admission = Promise.withResolvers<void>();
    const accepted = Promise.withResolvers<void>();
    const admit = business.storage.admit.bind(business.storage);
    vi.spyOn(business.storage, "admit").mockImplementationOnce(async (key) => {
      await admission.promise;
      return admit(key);
    });
    vi.spyOn(authService, "getSessionScope").mockReturnValue(scope);
    vi.spyOn(authService, "authFetch").mockImplementation(async () => {
      publishApiMutation(scope, "DELETE", "/api/podcast/feed/7");
      accepted.resolve();
      return new Response("invalid JSON", { status: 200 });
    });
    await act(async () => {
      business.runtime.setAvailable(false);
      business.runtime.setScope(scope);
      let settled = false;
      const removal = unsubscribe(7).then((result) => {
        settled = true;
        return result;
      });
      try {
        await accepted.promise;
        await vi.advanceTimersByTimeAsync(0);
        expect(business.runtime.getAdmission()).toBeNull();
        expect(settled).toBe(false);
      } finally {
        admission.resolve();
        await expect(removal).resolves.toEqual({});
      }
    });
    await flush();
    expect(subscriptions.feeds).toEqual([]);
  });

  it("observes saved subscriptions without syncing until explicitly refreshed", async () => {
    await prepareSubscriptions();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    mocks.request
      .mockClear()
      .mockImplementation(async () => Response.json(feed("fresh")));

    await mountSubscriptions(false);
    expect(subscriptions.feeds[0]?.title).toBe("saved");
    expect(mocks.request).not.toHaveBeenCalled();

    await act(async () => {
      await subscriptions.refetch();
    });
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(1);
    expect(subscriptions.feeds[0]?.title).toBe("fresh");
  });

  it("withdraws subscriptions on permission denial without a refresh loop", async () => {
    await prepareSubscriptions();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    mocks.request.mockResolvedValueOnce(Response.json({}, { status: 403 }));

    await mountSubscriptions();
    expect(subscriptions.feeds).toEqual([]);
    expect(subscriptions.hasError).toBe(true);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(2);
    await act(async () => renderer?.unmount());
    await mountSubscriptions();
    expect(subscriptions.feeds).toEqual([]);
    expect(subscriptions.hasError).toBe(true);
    expect(mocks.request).toHaveBeenCalledTimes(2);
    mocks.request.mockImplementation(async () =>
      Response.json(feed("reauthorized")),
    );
    await act(async () => {
      await subscriptions.refetch();
    });
    await flush();
    expect(subscriptions.feeds[0].title).toBe("reauthorized");
    expect(subscriptions.hasError).toBe(false);
    expect(mocks.request).toHaveBeenCalledTimes(3);
  });

  it("reports a retained subscription refresh failure once across unrelated redraws", async () => {
    await prepareSubscriptions();
    await vi.advanceTimersByTimeAsync(6 * 60_000);
    mocks.request.mockImplementation(async () =>
      Response.json({}, { status: 503 }),
    );
    const reported: NonNullable<typeof subscriptions.failure>[] = [];
    let redraw!: () => void;
    function View() {
      const [, setRevision] = React.useState(0);
      redraw = () => setRevision((value) => value + 1);
      subscriptions = useMobilePodcastSubscriptions({ scopeKey: "ui-scope" });
      const failure = subscriptions.failure;
      React.useEffect(() => {
        if (failure) reported.push(failure);
      }, [failure]);
      return null;
    }
    await act(async () => {
      renderer = create(
        <QueryClientProvider client={client}>
          <View />
        </QueryClientProvider>,
      );
    });
    await flush();
    const failure = subscriptions.failure;
    expect(failure).toBeTruthy();
    expect(subscriptions.feeds[0].title).toBe("saved");
    expect(mocks.request).toHaveBeenCalledTimes(2);
    for (let index = 0; index < 3; index += 1) {
      await act(async () => redraw());
      await flush();
    }
    expect(mocks.request).toHaveBeenCalledTimes(2);
    expect(subscriptions.failure).toBe(failure);
    expect(reported).toEqual([failure]);

    mocks.request.mockImplementation(async () => Response.json(feed("fresh")));
    await act(async () => {
      await subscriptions.refetch();
    });
    await flush();
    expect(subscriptions.failure).toBeNull();
    expect(subscriptions.feeds[0].title).toBe("fresh");

    mocks.request.mockImplementation(async () =>
      Response.json({}, { status: 503 }),
    );
    await act(async () => {
      await subscriptions.refetch();
    });
    await flush();
    expect(reported).toHaveLength(2);
    expect(reported[1]).not.toBe(failure);
    expect(subscriptions.feeds[0].title).toBe("fresh");
    expect(mocks.request).toHaveBeenCalledTimes(4);
  });

  it("does not expose the previous account after scope withdrawal", async () => {
    await prepareSubscriptions();
    await mountSubscriptions();
    mocks.request.mockReturnValue(new Promise<Response>(() => undefined));
    await act(async () =>
      mocks.cache.setScope(
        createCacheScope("https://backend.test", "account-b"),
      ),
    );
    await flush();
    expect(subscriptions.feeds).toEqual([]);
  });
});
