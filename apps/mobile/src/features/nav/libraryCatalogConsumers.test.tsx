import React from "react";
import type { AudiobookLibraryItem } from "@noquitlingo/api";
import { FlatList } from "react-native";
import {
  act,
  cleanupAsync,
  fireEvent,
  renderAsync,
  screen,
} from "@testing-library/react-native/pure";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
  CLIENT_CACHE_LIMITS,
} from "@noquitlingo/shared/client-cache";

import { createConsumerLocalDataFixture } from "../../test/consumerLocalDataFixture";
import {
  audiobookShelfLocalResource,
  comicShelfLocalResource,
  comicDisplayStateLocalResource,
  AUDIOBOOK_SHELF_ID,
  COMIC_SHELF_ID,
  COMIC_DISPLAY_STATE_ID,
} from "@noquitlingo/shared/local-data";

let business:
  Awaited<ReturnType<typeof createConsumerLocalDataFixture>> | undefined;
let boundCache: ClientReadCache | null = null;
const mocks = vi.hoisted(() => ({
  request: vi.fn(),
  cache: null as ClientReadCache | null,
  refresh: vi.fn(),
  token: vi.fn(),
  chooseUploadFiles: vi.fn(),
}));
vi.mock("@noquitlingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@noquitlingo/api")>()),
  authFetch: async (path: string, init: RequestInit) => {
    const response: Response = await mocks.request(path, init);
    if (response.ok && path.startsWith("/api/content/local-source-library?")) {
      return Response.json({
        sources: [
          {
            source_db_id: 1,
            source_id: "builtin:audiobook:local",
            source_type: "audiobook",
            title: "Audiobooks",
            summary: null,
            cover_url: null,
            items: [],
            item_count: 1,
            library_collections: [],
          },
          {
            source_db_id: 2,
            source_id: "builtin:visual-reading:local",
            source_type: "visual-reading",
            title: "Comics",
            summary: null,
            cover_url: null,
            items: [],
            item_count: 1,
            library_collections: [],
          },
        ],
      });
    }
    return response;
  },
}));
vi.mock("react-native", async () => {
  const React = await import("react");
  const { createReactNativeMock } =
    await import("../../test/reactNativeTestingMocks");
  const native = createReactNativeMock(React);
  return {
    ...native,
    AccessibilityInfo: {
      ...native.AccessibilityInfo,
      isReduceMotionEnabled: async () => true,
      isScreenReaderEnabled: async () => false,
    },
  };
});
// These tests exercise catalog state, not native virtualized layout.
vi.mock("@legendapp/list/react-native", async () => {
  const React = await import("react");
  const { FlatList } = await import("react-native");
  return {
    LegendList: (props: React.ComponentProps<typeof FlatList>) =>
      React.createElement(FlatList, props),
  };
});
vi.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mocks.cache,
}));
vi.mock("../visual-reading/comicApi", () => ({
  refreshVisualReadingIndex: mocks.refresh,
}));
vi.mock("../visual-reading/useComicImageAuthToken", () => ({
  useComicImageAuthToken: () => ({
    accessToken: null,
    syncAccessToken: mocks.token,
  }),
}));
vi.mock("./useComicOcrItemJobs", () => ({
  useComicOcrItemJobs: () => ({
    data: { jobsBySourceId: {}, startingSourceIds: {} },
    actions: { startJob: vi.fn() },
  }),
}));
vi.mock("../content-upload/MobileContentUploadProvider", () => ({
  useMobileContentUploadActions: () => ({
    chooseFiles: mocks.chooseUploadFiles,
  }),
}));
vi.mock("../audiobook/useAudiobookPlayback", () => ({
  useAudiobookPlayback: () => ({
    activeBookId: null,
    currentTrackId: null,
    isAudioBuffering: false,
    isAudioPlaying: false,
    playbackRate: 1,
  }),
}));
vi.mock("../../services/AudiobookPlaybackService", () => ({
  audiobookPlaybackService: {
    pause: () => Promise.resolve(),
    playBook: () => Promise.resolve(),
    resume: () => Promise.resolve(),
  },
}));
vi.mock("../../utils/analyticsTracker", () => ({
  trackEvent: vi.fn(),
  trackScreenView: vi.fn(),
}));
vi.mock("../../utils/mobileActionFailure", () => ({
  reportMobileActionFailure: vi.fn(),
  getMobileActionFailureFeedback: () => ({ message: "Library unavailable" }),
}));
vi.mock("../../components/nav/MobileNavBackdrop", () => ({
  MobileNavBackdrop: () => null,
}));
vi.mock("../visual-reading/ComicLibraryParts", async () => {
  const React = await import("react");
  const { Text } = await import("react-native");
  return {
    ComicLibraryCard: ({
      item,
    }: {
      item: { title: string; progressKnown: boolean };
    }) =>
      React.createElement(
        Text,
        { testID: "comic-card", accessibilityHint: String(item.progressKnown) },
        item.title,
      ),
  };
});
vi.mock("expo-router/react-navigation", async () => ({
  NavigationContext: (await import("react")).createContext(null),
}));

vi.mock("expo-router", async () => {
  const React = await import("react");
  return {
    useRouter: () => ({
      back: vi.fn(),
      canGoBack: () => false,
      push: vi.fn(),
      replace: vi.fn(),
    }),
    useSegments: () => ["(tabs)", "audiobook"],
    useFocusEffect: (effect: () => void) => React.useEffect(effect, [effect]),
  };
});

import AudiobookLibraryScreen from "../audiobook/screens/AudiobookLibraryScreen";
import ComicLibraryScreen from "../visual-reading/ComicLibraryScreen";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "../../components/ui/nativeNotice";
import { message } from "@noquitlingo/i18n";

const books: AudiobookLibraryItem[] = [
  {
    id: "one",
    title: "Saved audiobook",
    author: "Author",
    publisher: null,
    description: null,
    language: "en",
    cover_image_url: null,
    track_count: 3,
    has_subtitles: true,
    transcript_status: "completed",
    canonical_id: null,
    managed: false,
    subscribed: true,
    provenance_label: "RSS",
    feed_id: 1,
    source_kind: "rss",
  },
];
books.push(
  {
    ...books[0],
    id: "managed-one",
    title: "Managed audiobook one",
    managed: true,
    subscribed: false,
    feed_id: null,
    source_kind: "managed",
    provenance_label: "Managed library",
  },
  {
    ...books[0],
    id: "managed-two",
    title: "Managed audiobook two",
    managed: true,
    subscribed: false,
    feed_id: null,
    source_kind: "managed",
    provenance_label: "Managed library",
  },
);
const audiobooks = {
  items: books,
  total: books.length,
  limit: 50,
  offset: 0,
};
const comics = {
  items: [
    {
      id: "one",
      source_id: "comic:one:0",
      title: "Saved comic",
      page_count: 8,
      metadata: {},
      progress: {
        source_id: "comic:one:0",
        source_type: "comic",
        anchor: { kind: "page", index: 3 },
        is_completed: false,
      },
    },
  ],
};
const clients: QueryClient[] = [];
async function mount(Screen: React.ComponentType) {
  if (!business) business = await createConsumerLocalDataFixture(mocks.cache!);
  else if (boundCache !== mocks.cache) await business.rebind(mocks.cache!);
  boundCache = mocks.cache;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  clients.push(client);
  return renderAsync(
    <QueryClientProvider client={client}>
      <Screen />
    </QueryClientProvider>,
  );
}
const flush = () =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(100);
  });
const expectTitleVisible = (title: string) =>
  expect(screen.queryAllByText(title).length).toBeGreaterThan(0);
const expectTitleHidden = (title: string) =>
  expect(screen.queryAllByText(title)).toHaveLength(0);
afterEach(async () => {
  await cleanupAsync();
  for (const client of clients.splice(0)) client.clear();
  mocks.cache?.dispose();
  business?.dispose();
  business = undefined;
  boundCache = null;
  mocks.cache = null;
  vi.useRealTimers();
  vi.clearAllMocks();
  resetNativeNoticesForTests();
});

describe.each([
  ["audiobook", AudiobookLibraryScreen, "Saved audiobook"],
  ["comic", ComicLibraryScreen, "Saved comic"],
] as const)("%s dedicated library durable consumer", (_kind, Screen, title) => {
  it("renders disk content during an offline refresh, then withdraws on scope change", async () => {
    vi.useFakeTimers();
    const storage = createMemoryCacheStorage();
    mocks.cache = new ClientReadCache(storage);
    mocks.cache.setScope(createCacheScope("https://backend.test", "alice"));
    mocks.request.mockImplementation(async (path: string) =>
      Response.json(path.includes("catalog/comic") ? comics : audiobooks),
    );
    const view = await mount(Screen);
    await flush();
    expectTitleVisible(title);
    const context = await business!.runtime.context();
    expect(
      (await context.query({ collection: "library-sources", limit: 10 }))
        .records,
    ).toHaveLength(2);
    expect((await context.checkpoint("library:directory"))?.coverage).toBe(
      "complete",
    );
    await view.unmountAsync();
    mocks.cache.dispose();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(61_000);
    });
    mocks.cache = new ClientReadCache(storage);
    mocks.cache.setScope(createCacheScope("https://backend.test", "alice"));
    mocks.request.mockRejectedValue(new Error("offline"));
    await mount(Screen);
    await flush();
    expectTitleVisible(title);
    if (_kind === "audiobook") {
      expectTitleVisible("Managed audiobook one");
      expectTitleVisible("Managed audiobook two");
      expect((await business!.runtime.context()).scope).toBe(
        createCacheScope("https://backend.test", "alice"),
      );
    }
    expect(screen.queryByText("Try again")).toBeNull();
    expect(getActiveNativeNotice()).toBeNull();
    fireEvent(screen.UNSAFE_getByType(FlatList), "refresh");
    await flush();
    expect(getActiveNativeNotice()?.message).toEqual(
      message("common:refreshFailures.library"),
    );
    expect(getActiveNativeNotice()?.placement).toBe("top");
    mocks.request.mockImplementation(async (path: string) =>
      Response.json(path.includes("catalog/comic") ? comics : audiobooks),
    );
    fireEvent(screen.UNSAFE_getByType(FlatList), "refresh");
    await flush();
    expect(screen.queryByText("Try again")).toBeNull();
    expectTitleVisible(title);
    mocks.request.mockRejectedValue(new Error("offline"));
    resetNativeNoticesForTests();
    await act(async () =>
      mocks.cache!.setScope(createCacheScope("https://other.test", "alice")),
    );
    expectTitleHidden(title);
    await flush();
    expectTitleHidden(title);
    expect(getActiveNativeNotice()).toBeNull();
  });
  it("keeps background refresh quiet and shows the spinner only for a gesture", async () => {
    vi.useFakeTimers();
    mocks.cache = new ClientReadCache(createMemoryCacheStorage());
    mocks.cache.setScope(createCacheScope("https://backend.test", "alice"));
    const reply = (path: string) =>
      Response.json(path.includes("catalog/comic") ? comics : audiobooks);
    mocks.request.mockImplementation(async (path: string) => reply(path));
    await mount(Screen);
    await flush();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        CLIENT_CACHE_LIMITS.domains.navigation.freshMs + 1,
      );
    });
    const pending: (() => void)[] = [];
    mocks.request.mockImplementation(
      (path: string) =>
        new Promise<Response>((resolve) => {
          pending.push(() => resolve(reply(path)));
        }),
    );
    const list = () => screen.UNSAFE_getByType(FlatList);
    await act(async () => {
      void clients.at(-1)!.refetchQueries({
        predicate: (query) =>
          [AUDIOBOOK_SHELF_ID, COMIC_SHELF_ID, COMIC_DISPLAY_STATE_ID].includes(
            String(query.queryKey[4]),
          ),
      });
    });
    await flush();
    // Observing committed SQL again does not own HTTP synchronization.
    expect(pending).toHaveLength(0);
    expect(list().props.refreshing).toBe(false);
    const resources =
      _kind === "audiobook"
        ? [audiobookShelfLocalResource(mocks.request)]
        : [
            comicShelfLocalResource(mocks.request),
            comicDisplayStateLocalResource(mocks.request),
          ];
    let background!: Promise<unknown[]>;
    await act(async () => {
      background = Promise.all(
        resources.map((resource) =>
          business!.runtime.synchronize<unknown>(resource, true),
        ),
      );
    });
    await flush();
    expect(pending.length).toBeGreaterThan(0);
    expect(list().props.refreshing).toBe(false);
    await act(async () => {
      pending.splice(0).forEach((resolve) => resolve());
      await background;
    });
    await flush();
    act(() => list().props.onRefresh());
    await flush();
    expect(list().props.refreshing).toBe(true);
    await act(async () => pending.splice(0).forEach((resolve) => resolve()));
    await flush();
    expect(list().props.refreshing).toBe(false);
  });

  it("withdraws eligible content immediately on confirmed denial and does not loop", async () => {
    vi.useFakeTimers();
    mocks.cache = new ClientReadCache(createMemoryCacheStorage());
    mocks.cache.setScope(createCacheScope("https://backend.test", "alice"));
    mocks.request.mockImplementation(async (path: string) =>
      Response.json(path.includes("catalog/comic") ? comics : audiobooks),
    );
    await mount(Screen);
    await flush();
    expectTitleVisible(title);
    await act(async () => {
      await mocks.cache!.invalidateScope(
        createCacheScope("https://backend.test", "alice"),
        undefined,
        "forbidden",
      );
    });
    await flush();
    expectTitleHidden(title);
    const count = mocks.request.mock.calls.length;
    await flush();
    expect(mocks.request).toHaveBeenCalledTimes(count);
    expect(getActiveNativeNotice()).toBeNull();
  });
  it("reports an explicit recovery Retry through the existing notice", async () => {
    vi.useFakeTimers();
    mocks.cache = new ClientReadCache(createMemoryCacheStorage());
    mocks.cache.setScope(createCacheScope("https://backend.test", "alice"));
    mocks.request.mockRejectedValue(new Error("private network detail"));
    await mount(Screen);
    await flush();
    expect(getActiveNativeNotice()).toBeNull();
    fireEvent.press(screen.getByText("Try again"));
    await flush();
    expect(getActiveNativeNotice()?.message).toEqual(
      message("common:refreshFailures.library"),
    );
    expect(getActiveNativeNotice()?.placement).toBe("top");
    expectTitleHidden(title);
    expect(screen.queryByText("private network detail")).toBeNull();
  });
  it("retains an admitted catalog past cache age", async () => {
    vi.useFakeTimers();
    mocks.cache = new ClientReadCache(createMemoryCacheStorage());
    mocks.cache.setScope(createCacheScope("https://backend.test", "alice"));
    mocks.request.mockImplementation(async (path: string) =>
      Response.json(path.includes("catalog/comic") ? comics : audiobooks),
    );
    await mount(Screen);
    await flush();
    expectTitleVisible(title);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(
        CLIENT_CACHE_LIMITS.domains.navigation.displayMs + 1,
      );
    });
    expectTitleVisible(title);
  });
});

it("retains admitted comic progress without manufacturing a reset at cache age", async () => {
  vi.useFakeTimers();
  mocks.cache = new ClientReadCache(createMemoryCacheStorage());
  mocks.cache.setScope(createCacheScope("https://backend.test", "alice"));
  mocks.request.mockImplementation(async () => Response.json(comics));
  await mount(ComicLibraryScreen);
  await flush();
  expect(screen.getByTestId("comic-card").props.accessibilityHint).toBe("true");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(
      CLIENT_CACHE_LIMITS.domains["user-state-preview"].displayMs + 1,
    );
  });
  expect(screen.getByText("Saved comic")).toBeTruthy();
  expect(screen.getByTestId("comic-card").props.accessibilityHint).toBe("true");
});
