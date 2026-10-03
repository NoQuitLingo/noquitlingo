import React from "react";
import { Pressable } from "react-native";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  screen,
  waitFor,
} from "@testing-library/react-native/pure";
import {
  notifyContentUploadBatchCompleted,
  type LocalSourceLibrarySource,
} from "@lumoralingo/api";
import { useAuthStore } from "@lumoralingo/store";
import { createCurrentActivityTestProbe } from "@lumoralingo/shared/current-activity";
import { QueryClientProvider, notifyManager } from "@tanstack/react-query";
import { createClientReadQueryClient } from "@lumoralingo/shared";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";

import { renderWithProviders as renderNativeProviders } from "../../../test/renderWithProviders";
import { colorTokensByTheme } from "../../../styles/tokens";
import { LibraryCollectionOrganizer } from "./LibraryCollectionOrganizer";
import {
  getActiveNativeNotice,
  resetNativeNoticesForTests,
} from "../../../components/ui/nativeNotice";
import { message } from "@lumoralingo/i18n";
import {
  resetBooksLibraryScreenShelfSession as resetSourcesScreenShelfSession,
  setBooksLibraryScreenShelfSessionForTest as setSourcesScreenShelfSessionForTest,
  BooksLibraryScreen as SourcesScreen,
} from "./BooksLibraryScreen";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const activityProbe = createCurrentActivityTestProbe();
const cacheFixture = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  queries: null as unknown as ReturnType<typeof createClientReadQueryClient>,
  request: vi.fn(),
  nowOffset: 0,
}));
vi.mock("../../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => cacheFixture.cache,
}));
function renderWithProviders(element: React.ReactElement) {
  return renderNativeProviders(
    <QueryClientProvider client={cacheFixture.queries.client}>
      {element}
    </QueryClientProvider>,
  );
}

const sourcesScreenMocks = vi.hoisted(() => ({
  accessTokenListener: null as ((token: string | null) => void) | null,
  appStateChangeListeners: new Set<(state: string) => void>(),
  back: vi.fn(),
  getAccessToken: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  getLocalSourceLibrary: vi.fn(),
  legendListScrollState: { scroll: 0 },
  legendListScrollToOffset: vi.fn(),
  openItem: vi.fn(),
  removeLibraryEntry: vi.fn(),
  runtimeEpoch: 0,
  applyLibraryCollectionAI: vi.fn(),
  applyPendingLibraryCollectionAI: vi.fn(),
  previewLibraryCollectionAI: vi.fn(),
  previewPendingLibraryCollectionAI: vi.fn(),
  refreshContentIndex: vi.fn(),
  refreshAccessToken: vi.fn(),
  isTokenExpired: vi.fn(),
  getContentIndexStatus: vi.fn(),
  chooseContentUploadFiles: vi.fn(),
  focusEffectCleanups: [] as Array<() => void>,
  trackEvent: vi.fn(),
  trackScreenView: vi.fn(),
  useNavBackHandler: vi.fn(),
}));

vi.mock("react-native", async () => {
  const React = await import("react");
  const { createReactNativeMock } =
    await import("../../../test/reactNativeTestingMocks");
  const base = createReactNativeMock(React);
  // Native Pressable is accessible by default. Preserve that contract in this
  // retained adapter so role/name queries exercise the actual sheet controls.
  const Pressable = React.forwardRef<unknown, Record<string, unknown>>(
    (props, ref) =>
      React.createElement(base.Pressable, { accessible: true, ...props, ref }),
  );
  Pressable.displayName = "Pressable";
  return {
    ...base,
    Pressable,
    AccessibilityInfo: {
      isReduceMotionEnabled: vi.fn(async () => true),
    },
    AppState: {
      currentState: "active",
      addEventListener: vi.fn(
        (_event: string, listener: (state: string) => void) => {
          sourcesScreenMocks.appStateChangeListeners.add(listener);
          return {
            remove: () =>
              sourcesScreenMocks.appStateChangeListeners.delete(listener),
          };
        },
      ),
    },
    useWindowDimensions: () => ({ width: 390, height: 844 }),
  };
});

vi.mock("react-native-safe-area-context", async () => {
  const React = await import("react");
  const { createSafeAreaContextMock } =
    await import("../../../test/reactNativeTestingMocks");
  return createSafeAreaContextMock(React);
});

vi.mock("react-native-gesture-handler", async () => {
  return await import("../../../test/reactNativeGestureHandlerMock");
});

vi.mock("react-native-reanimated", async () => {
  return await import("../../../test/reactNativeReanimatedMock");
});

vi.mock("expo-image", async () => {
  const React = await import("react");
  return {
    Image: (props: Record<string, unknown>) =>
      React.createElement("ExpoImage", {
        ...props,
        testID: "source-cover-image",
      }),
  };
});

vi.mock("@legendapp/list/react-native", async () => {
  const React = await import("react");
  const renderOptionalComponent = (
    component:
      React.ComponentType<unknown> | React.ReactElement | null | undefined,
  ) => {
    if (!component) return null;
    return typeof component === "function"
      ? React.createElement(component)
      : component;
  };
  const LegendList = React.forwardRef<unknown, Record<string, any>>(
    (props, ref) => {
      const {
        data,
        keyExtractor,
        ListEmptyComponent,
        ListHeaderComponent,
        renderItem,
        ...rest
      } = props;
      const items = Array.from(data ?? []);
      React.useImperativeHandle(ref, () => ({
        getState: () => sourcesScreenMocks.legendListScrollState,
        scrollToOffset: sourcesScreenMocks.legendListScrollToOffset,
      }));
      return React.createElement(
        "LegendList",
        { ...rest, ref },
        renderOptionalComponent(ListHeaderComponent),
        items.length === 0
          ? renderOptionalComponent(ListEmptyComponent)
          : items.map((item, index) =>
              React.createElement(
                React.Fragment,
                { key: keyExtractor?.(item, index) ?? index },
                renderItem?.({ item, index }),
              ),
            ),
      );
    },
  );
  LegendList.displayName = "LegendList";
  return { LegendList };
});

vi.mock("expo-router", async () => {
  const React = await import("react");
  return {
    useFocusEffect: (callback: () => void | (() => void)) => {
      React.useEffect(() => {
        const cleanup = callback();
        if (typeof cleanup === "function") {
          sourcesScreenMocks.focusEffectCleanups.push(cleanup);
        }
        return cleanup;
      }, [callback]);
    },
    useRouter: () => ({
      back: sourcesScreenMocks.back,
      push: sourcesScreenMocks.push,
      replace: sourcesScreenMocks.replace,
    }),
  };
});

vi.mock("../../nav/useNavBackHandler", () => ({
  useNavBackHandler: sourcesScreenMocks.useNavBackHandler,
}));

vi.mock("../../content-upload/MobileContentUploadProvider", () => ({
  useMobileContentUploadActions: () => ({
    chooseFiles: sourcesScreenMocks.chooseContentUploadFiles,
  }),
}));

vi.mock("@lumoralingo/api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@lumoralingo/api")>()),
  authFetch: cacheFixture.request,
  localStorageAdapter: {
    getItem: vi.fn(async () => null),
    removeItem: vi.fn(async () => undefined),
    setItem: vi.fn(async () => undefined),
  },
  authService: {
    captureRuntimeGuard: () => {
      const epoch = sourcesScreenMocks.runtimeEpoch;
      return () => epoch === sourcesScreenMocks.runtimeEpoch;
    },
    getAccessToken: sourcesScreenMocks.getAccessToken,
    isTokenExpired: sourcesScreenMocks.isTokenExpired,
    refreshAccessToken: sourcesScreenMocks.refreshAccessToken,
    subscribeAccessToken: vi.fn((listener: (token: string | null) => void) => {
      sourcesScreenMocks.accessTokenListener = listener;
      return () => {
        if (sourcesScreenMocks.accessTokenListener === listener) {
          sourcesScreenMocks.accessTokenListener = null;
        }
      };
    }),
  },
  libraryEntriesApi: { remove: sourcesScreenMocks.removeLibraryEntry },
  sourcesApi: {
    applyLibraryCollectionAI: sourcesScreenMocks.applyLibraryCollectionAI,
    applyPendingLibraryCollectionAI:
      sourcesScreenMocks.applyPendingLibraryCollectionAI,
    getContentIndexStatus: sourcesScreenMocks.getContentIndexStatus,
    getLocalSourceLibrary: sourcesScreenMocks.getLocalSourceLibrary,
    openItem: sourcesScreenMocks.openItem,
    previewLibraryCollectionAI: sourcesScreenMocks.previewLibraryCollectionAI,
    previewPendingLibraryCollectionAI:
      sourcesScreenMocks.previewPendingLibraryCollectionAI,
    refreshContentIndex: sourcesScreenMocks.refreshContentIndex,
  },
}));

vi.mock("../../../utils/analyticsTracker", () => ({
  trackEvent: sourcesScreenMocks.trackEvent,
  trackScreenView: sourcesScreenMocks.trackScreenView,
}));

vi.mock("../../../utils/navHelpers", () => ({
  resolveAssetUrl: (value?: string | null) => value?.trim() || undefined,
  isProtectedAssetUrl: (value?: string | null) =>
    Boolean(value?.includes("/api/content/asset")),
}));

vi.mock("../../../lib/platform-init", () => ({
  getApiBaseUrl: () => "http://127.0.0.1:8000",
}));

vi.mock("lucide-react-native", () => {
  const Icon = (props: Record<string, unknown>) =>
    React.createElement("Icon", props);
  return {
    AlertTriangle: Icon,
    BookOpen: Icon,
    Bot: Icon,
    Check: Icon,
    CheckCircle2: Icon,
    ChevronDown: Icon,
    ChevronLeft: Icon,
    FileText: Icon,
    FileUp: Icon,
    Headphones: Icon,
    Images: Icon,
    Info: Icon,
    MoreHorizontal: Icon,
    Plus: Icon,
    Radio: Icon,
    RefreshCw: Icon,
    Search: Icon,
    Send: Icon,
    Settings: Icon,
    Target: Icon,
    WandSparkles: Icon,
    X: Icon,
  };
});

// These presentation fixtures describe a full library state, including several
// pre-pagination fixtures with books inside itemsLimit: 0 responses. Serve the
// directory/state projections and first book page from that SAME fixture state.
// Raw HTTP timing/counts and persistence are covered separately by cache tests.
function installLibraryFixtureTransport() {
  type Library = { sources: LocalSourceLibrarySource[] };
  let metadata: Promise<Library> | null = null;
  let latest: Library | null = null;
  const servedHeads = new Set<string>();
  const normalize = (value: Library): Library => ({
    sources: value.sources.map((source, index) => ({
      ...source,
      source_db_id: source.source_db_id ?? index + 1,
      item_count: source.item_count ?? source.items.length,
    })),
  });
  cacheFixture.request.mockImplementation(async (path: string) => {
    const params = new URL(path, "https://fixture.test").searchParams;
    const sourceId = params.get("source_id");
    const offset = Number(params.get("items_offset") ?? 0);
    const limit = Number(params.get("items_limit") ?? 0);
    const collectionKey = params.get("collection_key");
    if (!sourceId) {
      if (!metadata) {
        metadata = Promise.resolve(
          sourcesScreenMocks.getLocalSourceLibrary({ itemsLimit: 0 }),
        ).then((value: Library) => {
          latest = normalize(value);
          servedHeads.clear();
          return latest;
        });
        const current = metadata;
        void current
          .finally(() =>
            queueMicrotask(() => {
              if (metadata === current) metadata = null;
            }),
          )
          .catch(() => undefined);
      }
      return Response.json(await metadata);
    }
    if (metadata) await metadata;
    const source = latest?.sources.find(
      (source) => source.source_id === sourceId,
    );
    const headKey = `${sourceId}:${collectionKey ?? "all"}`;
    if (
      offset === 0 &&
      source?.items.length &&
      !servedHeads.has(headKey) &&
      (!collectionKey || !source.has_more_items)
    ) {
      servedHeads.add(headKey);
      const collection = source.library_collections?.find(
        (entry) => entry.collection_key === collectionKey,
      );
      const items = collection
        ? source.items.filter((item) => {
            const rules = collection.match_rules;
            const folder = item.library_folder?.folder_key ?? "";
            return (
              rules.item_ids?.includes(item.item_id) ||
              rules.folder_keys?.includes(folder) ||
              rules.folder_prefixes?.some(
                (prefix) =>
                  folder === prefix || folder.startsWith(`${prefix}/`),
              )
            );
          })
        : source.items;
      return Response.json({
        sources: [
          {
            ...source,
            items: items.slice(0, limit),
            items_offset: 0,
            items_limit: limit,
            has_more_items: source.has_more_items ?? items.length > limit,
          },
        ],
      });
    }
    const result = normalize(
      await sourcesScreenMocks.getLocalSourceLibrary({
        sourceId,
        collectionKey,
        itemsLimit: limit,
        itemsOffset: offset,
      }),
    );
    return Response.json(result);
  });
}

const localLibrary: {
  schema_version: string;
  sources: LocalSourceLibrarySource[];
} = {
  schema_version: "1.0",
  sources: [
    {
      source_db_id: 1,
      source_id: "builtin:reading:local",
      source_type: "reading",
      title: "Reading Library",
      summary: "Local EPUB books",
      cover_url: null,
      items: [
        {
          item_db_id: 101,
          item_id: "book-one",
          title: "Book One",
          item_type: "book",
          cover_url: "https://example.com/book-one.jpg",
          cover: null,
          summary: null,
          mode_capabilities: {
            reading: "native",
            sentence_study: "derivable",
          },
          resources: {},
          published_at: null,
          updated_at: "2026-01-01T00:00:00Z",
        },
        {
          item_db_id: 404,
          item_id: "pdf-one",
          title: "PDF One",
          item_type: "document",
          cover_url: null,
          cover: null,
          summary: null,
          mode_capabilities: {
            reading: "native",
            sentence_study: "unsupported",
          },
          resources: {},
          source_format: "pdf",
          published_at: null,
          updated_at: "2026-01-04T00:00:00Z",
        },
      ],
    },
    {
      source_db_id: 2,
      source_id: "builtin:visual-reading:local",
      source_type: "visual-reading",
      title: "Comic Library",
      summary: "Local comics",
      cover_url: null,
      items: [
        {
          item_db_id: 303,
          item_id: "comic-one",
          title: "Comic One",
          item_type: "comic_book",
          cover_url: null,
          cover: null,
          summary: null,
          mode_capabilities: {},
          resources: {},
          published_at: null,
          updated_at: "2026-01-03T00:00:00Z",
        },
      ],
    },
    {
      source_db_id: 3,
      source_id: "builtin:audiobook:local",
      source_type: "audiobook",
      title: "Audiobook Library",
      summary: "Local audiobooks",
      cover_url: null,
      items: [
        {
          item_db_id: 202,
          item_id: "audio-one",
          title: "Audio One",
          item_type: "audiobook",
          cover_url: null,
          cover: null,
          summary: null,
          mode_capabilities: {
            audiobook_casual: "native",
          },
          resources: {},
          published_at: null,
          updated_at: "2026-01-02T00:00:00Z",
        },
      ],
    },
  ],
};

const buildTestUser = (id: string) => ({
  id,
  email: `${id}@example.com`,
  username: id,
  avatar_url: null,
  role: "user" as const,
  is_active: true,
  created_at: "2026-01-01T00:00:00Z",
});

const flattenStyle = (style: unknown): Record<string, unknown> => {
  if (Array.isArray(style)) {
    return Object.assign({}, ...style.map(flattenStyle));
  }
  if (style && typeof style === "object") {
    return style as Record<string, unknown>;
  }
  return {};
};

type TestTreeNode = {
  parent?: TestTreeNode | null;
  props?: { style?: unknown };
};

const getNearestAncestorBackgroundColor = (node: TestTreeNode) => {
  let current = node.parent;
  while (current) {
    const backgroundColor = flattenStyle(current.props?.style).backgroundColor;
    if (backgroundColor) return backgroundColor;
    current = current.parent;
  }
  return undefined;
};

describe("BooksLibraryScreen", () => {
  beforeEach(() => {
    resetNativeNoticesForTests();
    notifyManager.setScheduler(queueMicrotask);
    cacheFixture.nowOffset = 0;
    cacheFixture.cache = new ClientReadCache(createMemoryCacheStorage(), {
      now: () => Date.now() + cacheFixture.nowOffset,
    });
    cacheFixture.cache.setScope("source-library:user-a:server-a");
    cacheFixture.queries = createClientReadQueryClient(cacheFixture.cache);
    cacheFixture.request.mockReset();
    installLibraryFixtureTransport();
    activityProbe.clear();
    sourcesScreenMocks.accessTokenListener = null;
    sourcesScreenMocks.appStateChangeListeners.clear();
    sourcesScreenMocks.back.mockReset();
    sourcesScreenMocks.getAccessToken.mockReset();
    sourcesScreenMocks.getAccessToken.mockResolvedValue(null);
    sourcesScreenMocks.isTokenExpired.mockReset();
    sourcesScreenMocks.isTokenExpired.mockResolvedValue(false);
    sourcesScreenMocks.push.mockReset();
    sourcesScreenMocks.replace.mockReset();
    sourcesScreenMocks.getLocalSourceLibrary.mockReset();
    sourcesScreenMocks.getLocalSourceLibrary.mockResolvedValue(localLibrary);
    sourcesScreenMocks.legendListScrollState.scroll = 0;
    sourcesScreenMocks.legendListScrollToOffset.mockReset();
    sourcesScreenMocks.runtimeEpoch = 0;
    sourcesScreenMocks.removeLibraryEntry.mockReset();
    sourcesScreenMocks.removeLibraryEntry.mockResolvedValue({});
    sourcesScreenMocks.openItem.mockReset();
    sourcesScreenMocks.openItem.mockResolvedValue({
      path: "/reading",
      query: { source_id: "book-one" },
    });
    sourcesScreenMocks.applyLibraryCollectionAI.mockReset();
    sourcesScreenMocks.applyPendingLibraryCollectionAI.mockReset();
    sourcesScreenMocks.previewLibraryCollectionAI.mockReset();
    sourcesScreenMocks.previewPendingLibraryCollectionAI.mockReset();
    sourcesScreenMocks.trackEvent.mockReset();
    sourcesScreenMocks.trackScreenView.mockReset();
    sourcesScreenMocks.useNavBackHandler.mockReset();
    sourcesScreenMocks.refreshContentIndex.mockReset();
    sourcesScreenMocks.refreshContentIndex.mockResolvedValue({
      status: "queued",
    });
    sourcesScreenMocks.refreshAccessToken.mockReset();
    sourcesScreenMocks.refreshAccessToken.mockResolvedValue(undefined);
    sourcesScreenMocks.getContentIndexStatus.mockReset();
    sourcesScreenMocks.getContentIndexStatus.mockResolvedValue({
      status: "idle",
    });
    sourcesScreenMocks.chooseContentUploadFiles.mockReset();
    sourcesScreenMocks.chooseContentUploadFiles.mockResolvedValue(undefined);
    sourcesScreenMocks.focusEffectCleanups = [];
    useAuthStore.setState({ user: buildTestUser("user-a") });
    resetSourcesScreenShelfSession();
  });

  afterEach(async () => {
    await act(async () => {
      cacheFixture.queries.dispose();
      cacheFixture.cache.dispose();
    });
    notifyManager.setScheduler((callback) => setTimeout(callback, 0));
    vi.useRealTimers();
  });

  const renderSourcesScreen = async () => {
    renderWithProviders(<SourcesScreen hideBack />);
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });
  };

  it("keeps public Library categories available before the first directory response", async () => {
    let resolveDirectory!: (value: typeof localLibrary) => void;
    sourcesScreenMocks.getLocalSourceLibrary.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDirectory = resolve;
        }),
    );

    await renderSourcesScreen();

    expect(
      screen.getByLabelText("Books").props.accessibilityState.selected,
    ).toBe(true);
    expect(screen.getByLabelText("Audiobooks")).toBeTruthy();
    expect(screen.queryByLabelText(/Comics/)).toBeNull();
    expect(screen.queryByLabelText("Podcasts")).toBeNull();

    fireEvent.press(screen.getByLabelText("Audiobooks"));
    expect(sourcesScreenMocks.replace.mock.calls).toEqual([
      ["/(tabs)/library?category=audiobooks"],
    ]);

    await act(async () => resolveDirectory(localLibrary));
    await waitFor(() =>
      expect(screen.getByLabelText("Open Book One details")).toBeTruthy(),
    );
    expect(screen.queryByText("Comic One")).toBeNull();
  });

  it("binds the collection organizer to the fixed Books source", async () => {
    await renderSourcesScreen();
    await waitFor(() => expect(screen.getByText("Book One")).toBeTruthy());

    expect(
      screen.UNSAFE_getByType(LibraryCollectionOrganizer).props.source
        .source_id,
    ).toBe("builtin:reading:local");
  });

  it("opens the global upload picker from the Books header", async () => {
    await renderSourcesScreen();

    expect(screen.getByText("Add")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Add files"));

    expect(sourcesScreenMocks.chooseContentUploadFiles).toHaveBeenCalledOnce();
  });

  it.each([false, true])(
    "refreshes source membership and only the Books page after upload (empty=%s)",
    async (empty) => {
      if (empty) {
        sourcesScreenMocks.getLocalSourceLibrary.mockResolvedValue({
          sources: [],
        });
      }
      await renderSourcesScreen();
      await waitFor(() =>
        expect(
          screen.getByText(empty ? "No books yet" : "Book One"),
        ).toBeTruthy(),
      );

      const readingSource = localLibrary.sources[0]!;
      const uploadedBook = {
        ...readingSource.items[0]!,
        item_db_id: 818,
        item_id: "uploaded-book",
        title: "Uploaded Book",
      };
      const pending: { path: string; resolve: (response: Response) => void }[] =
        [];
      cacheFixture.request.mockImplementation(
        (path: string) =>
          new Promise<Response>((resolve) => pending.push({ path, resolve })),
      );

      act(() => notifyContentUploadBatchCompleted("another-account"));
      expect(pending).toHaveLength(0);
      act(() => {
        notifyContentUploadBatchCompleted("source-library:user-a:server-a");
      });

      await waitFor(() => expect(pending).toHaveLength(3));
      const pageRequests = pending.filter(({ path }) =>
        path.includes("source_id="),
      );
      expect(pageRequests).toHaveLength(1);
      expect(pageRequests[0]!.path).toContain(
        "source_id=builtin%3Areading%3Alocal",
      );
      expect(pageRequests[0]!.path).toContain("items_limit=36");
      expect(
        pending
          .filter(({ path }) => !path.includes("source_id="))
          .every(({ path }) => path.includes("items_limit=0")),
      ).toBe(true);
      expect(
        screen.getByLabelText("Books").props.accessibilityState.selected,
      ).toBe(true);
      expect(
        screen.getByText(empty ? "No books yet" : "Book One"),
      ).toBeTruthy();
      expect(screen.queryByText("Uploaded Book")).toBeNull();

      await act(async () => {
        for (const { resolve } of pending) {
          resolve(
            Response.json({
              sources: [
                {
                  ...readingSource,
                  items: [uploadedBook, ...(empty ? [] : readingSource.items)],
                  item_count: empty ? 1 : readingSource.items.length + 1,
                  items_limit: 36,
                  items_offset: 0,
                  has_more_items: false,
                },
              ],
            }),
          );
        }
      });

      await waitFor(() =>
        expect(screen.getByText("Uploaded Book")).toBeTruthy(),
      );
      expect(screen.queryByText("No books yet")).toBeNull();
      expect(screen.queryByText("Comic One")).toBeNull();
      expect(sourcesScreenMocks.refreshContentIndex).not.toHaveBeenCalled();
    },
  );

  it("reloads shelf state when the authenticated account changes", async () => {
    const nextAccountLibrary = {
      ...localLibrary,
      sources: localLibrary.sources.map((source, sourceIndex) =>
        sourceIndex === 0
          ? {
              ...source,
              items: source.items.map((item, itemIndex) =>
                itemIndex === 0
                  ? {
                      ...item,
                      item_db_id: 909,
                      item_id: "new-account-book",
                      title: "New Account Book",
                    }
                  : item,
              ),
            }
          : source,
      ),
    };
    sourcesScreenMocks.getLocalSourceLibrary
      .mockResolvedValueOnce(localLibrary)
      .mockResolvedValueOnce(nextAccountLibrary);

    const rendered = renderWithProviders(<SourcesScreen hideBack />);
    await waitFor(() => expect(rendered.getByText("Book One")).toBeTruthy());

    await act(async () => {
      useAuthStore.setState({ user: buildTestUser("user-b") });
      cacheFixture.cache.setScope("source-library:user-b:server-a");
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

    await waitFor(() => {
      expect(screen.getByText("New Account Book")).toBeTruthy();
    });
    expect(screen.queryByText("Book One")).toBeNull();
    expect(sourcesScreenMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(2);
  });

  it("uses the shared Home backdrop for a continuous status-bar surface", async () => {
    await renderSourcesScreen();

    expect(
      flattenStyle(screen.getByTestId("mobile-nav-backdrop").props.style),
    ).toMatchObject({
      backgroundColor: colorTokensByTheme.light.surface.canvas,
    });
  });

  it("places the icon-only AI action after collection chips without a heading", async () => {
    sourcesScreenMocks.getLocalSourceLibrary.mockResolvedValue({
      ...localLibrary,
      sources: localLibrary.sources.map((source) =>
        source.source_id === "builtin:reading:local"
          ? {
              ...source,
              library_collections: [
                {
                  collection_db_id: 12,
                  collection_key: "system:unclassified",
                  title: "Unclassified",
                  item_count: 1,
                  origin: "fallback",
                  pinned_home: false,
                  match_rules: { item_ids: ["pdf-one"] },
                },
                {
                  collection_db_id: 11,
                  collection_key: "intent:technology",
                  title: "Technology",
                  item_count: 1,
                  origin: "intent_llm",
                  pinned_home: false,
                  match_rules: { item_ids: ["book-one"] },
                },
              ],
            }
          : source,
      ),
    });

    await renderSourcesScreen();

    expect(screen.queryByText("Library collections")).toBeNull();
    expect(screen.queryByText("2 items")).toBeNull();
    expect(screen.getByLabelText("Search books")).toBeTruthy();
    expect(screen.queryByText("AI")).toBeNull();
    expect(screen.queryByText("Auto")).toBeNull();
    const collectionActions = screen
      .UNSAFE_getAllByType(Pressable)
      .map((node) => node.props.accessibilityLabel)
      .filter(
        (label) =>
          typeof label === "string" &&
          (label.startsWith("All collections") ||
            label.startsWith("Technology") ||
            label.startsWith("Unclassified") ||
            label === "Reorganize with AI"),
      );
    expect(collectionActions).toEqual([
      "All collections, 2 items",
      "Technology, 1 item",
      "Unclassified, 1 item",
      "Reorganize with AI",
    ]);
  });

  it("resets the collection strip without showing post-apply copy", async () => {
    const oldCollections = [
      "Old one",
      "Old two",
      "Old three",
      "Old four",
      "Old five",
    ].map((title, index) => ({
      collection_db_id: 20 + index,
      collection_key: `intent:old-${index}`,
      title,
      item_count: 1,
      origin: "intent_llm" as const,
      pinned_home: false,
      match_rules: { item_ids: [index === 0 ? "book-one" : "pdf-one"] },
    }));
    const newCollections = [
      {
        collection_db_id: 31,
        collection_key: "intent:technology",
        title: "Technology",
        item_count: 1,
        origin: "intent_llm" as const,
        pinned_home: false,
        match_rules: { item_ids: ["book-one"] },
      },
      {
        collection_db_id: 32,
        collection_key: "system:unclassified",
        title: "Unclassified",
        item_count: 1,
        origin: "fallback" as const,
        pinned_home: false,
        match_rules: { item_ids: ["pdf-one"] },
      },
    ];
    const libraryWithCollections = (
      collections: LocalSourceLibrarySource["library_collections"],
    ) => ({
      ...localLibrary,
      sources: localLibrary.sources.map((source) =>
        source.source_id === "builtin:reading:local"
          ? { ...source, library_collections: collections }
          : source,
      ),
    });
    let currentLibrary = libraryWithCollections(oldCollections);
    sourcesScreenMocks.getLocalSourceLibrary.mockImplementation(
      async () => currentLibrary,
    );

    await renderSourcesScreen();

    expect(
      screen.getByTestId("library-collection-filter-scroll-0").props
        .removeClippedSubviews,
    ).toBe(false);
    expect(screen.getByLabelText("Old five, 1 item")).toBeTruthy();

    currentLibrary = libraryWithCollections(newCollections);
    const organizer = screen.UNSAFE_getByType(LibraryCollectionOrganizer);
    await act(async () => {
      await organizer.props.onApplied(
        "2 collections applied. 1 book remains in Unclassified.",
      );
    });

    await waitFor(() => {
      expect(
        screen.getByTestId("library-collection-filter-scroll-1"),
      ).toBeTruthy();
      expect(screen.getByLabelText("Technology, 1 item")).toBeTruthy();
    });
    expect(
      screen.queryByTestId("library-collection-filter-scroll-0"),
    ).toBeNull();
    expect(screen.queryByLabelText("Old five, 1 item")).toBeNull();
    expect(
      screen.queryByText(
        "2 collections applied. 1 book remains in Unclassified.",
      ),
    ).toBeNull();
  });

  it("never pages sources while the collection strip is being dragged", async () => {
    await renderSourcesScreen();

    let collectionScroll = screen.getByLabelText(
      "All collections, 2 items",
    ).parent;
    while (collectionScroll && collectionScroll.props.horizontal !== true) {
      collectionScroll = collectionScroll.parent;
    }

    expect(collectionScroll).toBeTruthy();
    let topControlAncestor = collectionScroll;
    while (topControlAncestor) {
      expect(topControlAncestor.props.gesture).toBeUndefined();
      topControlAncestor = topControlAncestor.parent;
    }
    expect(
      screen.getByTestId("source-shelf-pager").props.gesture,
    ).toBeUndefined();
  });

  it("opens book and PDF modes from the fixed Books shelf", async () => {
    await renderSourcesScreen();

    expect(screen.queryByText("Reading Library")).toBeNull();
    expect(screen.getByText("Book One")).toBeTruthy();
    expect(screen.getAllByText("PDF One").length).toBeGreaterThan(0);
    expect(screen.queryByText("Comic One")).toBeNull();
    expect(screen.queryByText("Audio One")).toBeNull();

    fireEvent.press(screen.getByLabelText("Open PDF One details"));
    expect(screen.getByLabelText("Back to Library")).toBeTruthy();
    expect(screen.getByText("Study Modes")).toBeTruthy();
    expect(screen.queryByText("Sentence Study")).toBeNull();
    fireEvent.press(screen.getByText("Reading"));
    expect(sourcesScreenMocks.openItem).not.toHaveBeenCalledWith(
      404,
      expect.anything(),
    );
    expect(sourcesScreenMocks.push).toHaveBeenCalledWith("/pdf/pdf-one");
    fireEvent.press(screen.getByLabelText("Back to Library"));

    fireEvent.press(screen.getByLabelText("Open Book One details"));
    expect(screen.getByText("Sentence Study")).toBeTruthy();
    fireEvent.press(screen.getByText("Reading"));
    await act(async () => {
      await Promise.resolve();
    });

    expect(sourcesScreenMocks.openItem).toHaveBeenCalledWith(101, "reading");
    expect(sourcesScreenMocks.push).toHaveBeenCalledWith("/reading/book-one");
    expect(
      activityProbe
        .getContext()
        .recent.filter((entry) => entry.type === "library.item_opened.v1"),
    ).toHaveLength(2);
  });

  it("removes only the selected book with exact item_id, retains the shelf, and offers direct retry", async () => {
    let rejectRemoval!: (error: Error) => void;
    sourcesScreenMocks.removeLibraryEntry.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectRemoval = reject;
        }),
    );
    await renderSourcesScreen();
    const shelf = screen.getByTestId("source-shelf-grid");
    fireEvent.press(screen.getByLabelText("Open Book One details"));
    fireEvent.press(screen.getByLabelText(/Remove Book One/));
    fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(sourcesScreenMocks.removeLibraryEntry).not.toHaveBeenCalled();
    expect(screen.getByText("Study Modes")).toBeTruthy();
    fireEvent.press(screen.getByLabelText(/Remove Book One/));
    fireEvent.press(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(sourcesScreenMocks.removeLibraryEntry).toHaveBeenCalledTimes(1),
    );
    expect(sourcesScreenMocks.removeLibraryEntry).toHaveBeenCalledWith(
      "reading",
      "book-one",
      { signal: expect.any(AbortSignal) },
    );
    expect(
      screen.getByRole("button", { name: /^Removing/ }).props.accessibilityState
        .disabled,
    ).toBe(true);
    await act(async () =>
      rejectRemoval(new Error("private /files/book-one?token=secret")),
    );
    expect(screen.getByRole("alert")).toBeTruthy();
    expect(screen.queryByText(/secret|\/files/)).toBeNull();
    const readCount = cacheFixture.request.mock.calls.length;
    fireEvent.press(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(screen.queryByText("Study Modes")).toBeNull());
    expect(screen.getByTestId("source-shelf-grid")).toBe(shelf);
    expect(sourcesScreenMocks.removeLibraryEntry).toHaveBeenCalledTimes(2);
    expect(sourcesScreenMocks.back).not.toHaveBeenCalled();
    expect(cacheFixture.request).toHaveBeenCalledTimes(readCount);
    expect(getActiveNativeNotice()?.message).toEqual(
      message("content:libraryRemoval.success", { title: "Book One" }),
    );
  });

  it("does not offer entry removal for plain text or non-book detail", async () => {
    sourcesScreenMocks.getLocalSourceLibrary.mockResolvedValue({
      ...localLibrary,
      sources: [
        {
          ...localLibrary.sources[0]!,
          items: [
            {
              ...localLibrary.sources[0]!.items[0]!,
              source_format: "plain_text",
            },
            localLibrary.sources[0]!.items[1]!,
          ],
        },
      ],
    });
    await renderSourcesScreen();
    fireEvent.press(screen.getByLabelText("Open Book One details"));
    expect(screen.queryByLabelText(/Remove Book One/)).toBeNull();
    fireEvent.press(screen.getByLabelText("Back to Library"));
    fireEvent.press(screen.getByLabelText("Open PDF One details"));
    expect(screen.queryByLabelText(/Remove PDF One/)).toBeNull();
    expect(sourcesScreenMocks.removeLibraryEntry).not.toHaveBeenCalled();
  });

  it("retires a prepared removal across account A→B→A before late confirmation", async () => {
    await renderSourcesScreen();
    fireEvent.press(screen.getByLabelText("Open Book One details"));
    fireEvent.press(screen.getByLabelText(/Remove Book One/));
    const lateConfirm = screen.getByRole("button", { name: "Remove" }).props
      .onPress;
    await act(async () => {
      sourcesScreenMocks.runtimeEpoch += 1;
      cacheFixture.cache.setScope("source-library:user-b:server-a");
      sourcesScreenMocks.runtimeEpoch += 1;
      cacheFixture.cache.setScope("source-library:user-a:server-a");
      lateConfirm();
    });
    expect(sourcesScreenMocks.removeLibraryEntry).not.toHaveBeenCalled();
    expect(screen.queryByTestId("library-entry-removal-modal")).toBeNull();
    expect(getActiveNativeNotice()).toBeNull();
  });

  it("does not reopen removed detail when cache withdrawal precedes success and the same item is reimported", async () => {
    let finishRemoval!: (value: object) => void;
    sourcesScreenMocks.removeLibraryEntry.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRemoval = resolve;
        }),
    );
    await renderSourcesScreen();
    const shelf = screen.getByTestId("source-shelf-grid");
    fireEvent.press(screen.getByLabelText("Open Book One details"));
    fireEvent.press(screen.getByLabelText(/Remove Book One/));
    fireEvent.press(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(sourcesScreenMocks.removeLibraryEntry).toHaveBeenCalledTimes(1),
    );

    // The API owns invalidation. Model its cache notification while the remove
    // promise is still pending, rather than invoking any screen refresh action.
    sourcesScreenMocks.getLocalSourceLibrary.mockResolvedValue({
      ...localLibrary,
      sources: [{ ...localLibrary.sources[0]!, items: [], item_count: 0 }],
    });
    installLibraryFixtureTransport();
    await act(async () => {
      await cacheFixture.cache.invalidate(["navigation"]);
    });
    await waitFor(() =>
      expect(screen.queryByLabelText("Open Book One details")).toBeNull(),
    );
    expect(screen.getByRole("button", { name: /^Removing/ })).toBeTruthy();
    await act(async () => finishRemoval({}));
    expect(screen.queryByTestId("library-entry-removal-modal")).toBeNull();

    // An explicit reimport publishes the same stable item/db identities.
    sourcesScreenMocks.getLocalSourceLibrary.mockResolvedValue(localLibrary);
    installLibraryFixtureTransport();
    await act(async () => {
      await cacheFixture.cache.refresh(["navigation"]);
    });
    await waitFor(() =>
      expect(screen.getByLabelText("Open Book One details")).toBeTruthy(),
    );
    expect(screen.getByTestId("source-shelf-grid")).toBe(shelf);
    expect(screen.queryByText("Study Modes")).toBeNull();
    expect(screen.queryByLabelText("Back to Library")).toBeNull();
    expect(sourcesScreenMocks.removeLibraryEntry).toHaveBeenCalledTimes(1);
  });

  it("keeps a newer same-account detail when the previous book removal completes", async () => {
    let finishRemoval!: (value: object) => void;
    sourcesScreenMocks.removeLibraryEntry.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishRemoval = resolve;
        }),
    );
    await renderSourcesScreen();
    fireEvent.press(screen.getByLabelText("Open Book One details"));
    const backFromOriginalDetail = screen.getByLabelText("Back to Library");
    const nextDetail = screen.getByLabelText("Open PDF One details");
    fireEvent.press(screen.getByLabelText(/Remove Book One/));
    fireEvent.press(screen.getByRole("button", { name: "Remove" }));
    await waitFor(() =>
      expect(sourcesScreenMocks.removeLibraryEntry).toHaveBeenCalledTimes(1),
    );

    // Model a same-account navigation command delivered behind the modal.
    // This is not a claim that native touch events can pass through a modal.
    fireEvent.press(backFromOriginalDetail);
    fireEvent.press(nextDetail);
    await act(async () => finishRemoval({}));
    expect(screen.queryByTestId("library-entry-removal-modal")).toBeNull();
    expect(screen.getByText("Study Modes")).toBeTruthy();
    expect(screen.queryByText("Sentence Study")).toBeNull();
    fireEvent.press(screen.getByText("Reading"));
    expect(sourcesScreenMocks.push).toHaveBeenCalledWith("/pdf/pdf-one");
  });

  it("searches the full shelf and renders one stable result page", async () => {
    sourcesScreenMocks.getLocalSourceLibrary
      .mockResolvedValueOnce(localLibrary)
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            ...localLibrary.sources[0],
            item_count: 5,
            has_more_items: false,
            items: Array.from({ length: 5 }, (_, index) => ({
              ...localLibrary.sources[0].items[0],
              item_db_id: 501 + index,
              item_id: `course-101-volume-${index + 1}`,
              title: `Course 101 Volume ${index + 1}`,
            })),
          },
        ],
      });
    await renderSourcesScreen();

    const search = screen.getByLabelText("Search books");
    expect(screen.getByText("Book One")).toBeTruthy();
    expect(screen.getAllByText("PDF One").length).toBeGreaterThan(0);

    fireEvent.changeText(search, "101");

    await waitFor(() =>
      expect(sourcesScreenMocks.getLocalSourceLibrary).toHaveBeenLastCalledWith(
        {
          collectionKey: null,
          itemsLimit: 36,
          itemsOffset: 0,
          searchQuery: "101",
          sourceId: "builtin:reading:local",
        },
      ),
    );
    expect(screen.getAllByText(/Course 101 Volume/)).toHaveLength(5);
    expect(screen.queryByText("Book One")).toBeNull();
    expect(sourcesScreenMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(2);

    fireEvent.press(screen.getByLabelText("Clear library search"));

    expect(screen.getByText("Book One")).toBeTruthy();
    expect(screen.getAllByText("PDF One").length).toBeGreaterThan(0);
    expect(screen.queryByText(/Course 101 Volume/)).toBeNull();
  });

  it("disables visible-content anchoring while search changes the shelf data", async () => {
    await renderSourcesScreen();

    fireEvent.changeText(screen.getByLabelText("Search books"), "pdf");
    fireEvent.press(screen.getByLabelText("Clear library search"));

    expect(
      screen.getByTestId("source-shelf-grid").props
        .maintainVisibleContentPosition,
    ).toBe(false);
    expect(sourcesScreenMocks.legendListScrollToOffset).not.toHaveBeenCalled();
    expect(sourcesScreenMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(1);
  });
  it("keeps the latest collection shelf when selections change during paging", async () => {
    const technologyCollection = {
      collection_db_id: 11,
      collection_key: "intent:technology",
      title: "Technology",
      item_count: 1,
      origin: "intent_llm" as const,
      pinned_home: false,
      match_rules: { item_ids: ["book-one"] },
    };
    const unclassifiedCollection = {
      collection_db_id: 12,
      collection_key: "system:unclassified",
      title: "Unclassified",
      item_count: 1,
      origin: "fallback" as const,
      pinned_home: false,
      match_rules: { item_ids: ["pdf-one"] },
    };
    const initialLibrary = {
      ...localLibrary,
      sources: localLibrary.sources.map((source) =>
        source.source_id === "builtin:reading:local"
          ? {
              ...source,
              item_count: 2,
              has_more_items: true,
              items: [source.items[0]],
              library_collections: [
                technologyCollection,
                unclassifiedCollection,
              ],
            }
          : source,
      ),
    };
    const pageLibrary = (item: LocalSourceLibrarySource["items"][number]) => ({
      ...initialLibrary,
      sources: initialLibrary.sources.map((source) =>
        source.source_id === "builtin:reading:local"
          ? {
              ...source,
              has_more_items: false,
              item_count: 1,
              items: [item],
            }
          : source,
      ),
    });
    const createDeferred = () => {
      let resolve!: (value: typeof initialLibrary) => void;
      const promise = new Promise<typeof initialLibrary>((resolvePromise) => {
        resolve = resolvePromise;
      });
      return { promise, resolve };
    };
    const technologyPage = createDeferred();
    const unclassifiedPage = createDeferred();

    sourcesScreenMocks.getLocalSourceLibrary.mockImplementation((request) => {
      if (request.itemsLimit === 0) return Promise.resolve(initialLibrary);
      if (request.collectionKey === technologyCollection.collection_key) {
        return technologyPage.promise;
      }
      if (request.collectionKey === unclassifiedCollection.collection_key) {
        return unclassifiedPage.promise;
      }
      return Promise.reject(new Error("Unexpected shelf request"));
    });

    await renderSourcesScreen();

    fireEvent.press(screen.getByLabelText("Technology, 1 item"));
    await waitFor(() =>
      expect(sourcesScreenMocks.getLocalSourceLibrary).toHaveBeenCalledWith({
        collectionKey: technologyCollection.collection_key,
        itemsLimit: 36,
        itemsOffset: 0,
        sourceId: "builtin:reading:local",
      }),
    );

    fireEvent.press(screen.getByLabelText("Unclassified, 1 item"));
    await waitFor(() =>
      expect(sourcesScreenMocks.getLocalSourceLibrary).toHaveBeenCalledWith({
        collectionKey: unclassifiedCollection.collection_key,
        itemsLimit: 36,
        itemsOffset: 0,
        sourceId: "builtin:reading:local",
      }),
    );

    await act(async () => {
      unclassifiedPage.resolve(pageLibrary(localLibrary.sources[0].items[1]));
      await Promise.resolve();
    });
    await act(async () => {
      technologyPage.resolve(pageLibrary(localLibrary.sources[0].items[0]));
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(screen.getByLabelText("Open PDF One details")).toBeTruthy();
    });
    expect(screen.queryByText("No items in this source shelf yet.")).toBeNull();
  });

  it("replaces protected cover tokens after auth rotation and app resume", async () => {
    let currentToken = "initial-token";
    let tokenExpired = false;
    sourcesScreenMocks.getAccessToken.mockImplementation(
      async () => currentToken,
    );
    sourcesScreenMocks.isTokenExpired.mockImplementation(
      async () => tokenExpired,
    );
    sourcesScreenMocks.refreshAccessToken.mockImplementation(async () => {
      currentToken = "resumed-token";
      tokenExpired = false;
    });
    sourcesScreenMocks.getLocalSourceLibrary.mockResolvedValue({
      ...localLibrary,
      sources: localLibrary.sources.map((source, sourceIndex) =>
        sourceIndex !== 0
          ? source
          : {
              ...source,
              items: source.items.map((item, itemIndex) =>
                itemIndex !== 0
                  ? item
                  : {
                      ...item,
                      cover_url:
                        "http://127.0.0.1:8000/api/content/asset?source_id=epub%3Abook-one%3A0&path=cover.jpg",
                    },
              ),
            },
      ),
    });

    await renderSourcesScreen();

    const getProtectedCover = () =>
      screen
        .getAllByTestId("source-cover-image")
        .find((image) =>
          String(image.props.source?.uri || "").includes("/api/content/asset"),
        );

    await waitFor(() => {
      expect(getProtectedCover()?.props.source?.headers?.Authorization).toBe(
        "Bearer initial-token",
      );
    });
    const coverUri = getProtectedCover()?.props.source?.uri;
    expect(new URL(coverUri).searchParams.has("token")).toBe(false);
    expect(new URL(coverUri).searchParams.has("access_token")).toBe(false);

    await act(async () => {
      currentToken = "rotated-token";
      sourcesScreenMocks.accessTokenListener?.(currentToken);
    });
    await waitFor(() => {
      expect(getProtectedCover()?.props.source?.headers?.Authorization).toBe(
        "Bearer rotated-token",
      );
    });

    await act(async () => {
      sourcesScreenMocks.appStateChangeListeners.forEach((listener) =>
        listener("background"),
      );
    });
    currentToken = "rotated-token";
    tokenExpired = true;
    await act(async () => {
      sourcesScreenMocks.appStateChangeListeners.forEach((listener) =>
        listener("active"),
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    await waitFor(() => {
      expect(getProtectedCover()?.props.source?.headers?.Authorization).toBe(
        "Bearer resumed-token",
      );
    });
    expect(getProtectedCover()?.props.source?.uri).toBe(coverUri);
    expect(sourcesScreenMocks.refreshAccessToken).toHaveBeenCalledTimes(1);
  });

  it("uses neutral placeholders for image-backed source covers", async () => {
    await renderSourcesScreen();

    const shelfCoverImage = screen.getAllByTestId("source-cover-image")[0];
    expect(getNearestAncestorBackgroundColor(shelfCoverImage)).toBe(
      colorTokensByTheme.light.surface.subtle,
    );

    fireEvent.press(screen.getByLabelText("Open Book One details"));

    const coverImages = screen.getAllByTestId("source-cover-image");
    const detailCoverImage = coverImages[coverImages.length - 1];
    expect(getNearestAncestorBackgroundColor(detailCoverImage)).toBe(
      colorTokensByTheme.light.surface.subtle,
    );
  });

  it("does not wrap the shelf header in horizontal motion", async () => {
    await renderSourcesScreen();

    const ancestorTypes: unknown[] = [];
    let current = screen.getByTestId("source-shelf-grid").parent;
    while (current) {
      ancestorTypes.push(current.type);
      current = current.parent;
    }

    expect(ancestorTypes).not.toContain("Animated.View");
  });

  it("refreshes the reading shelf scope when PDF items are present", async () => {
    await renderSourcesScreen();

    fireEvent.press(screen.getByLabelText("Refresh"));

    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(sourcesScreenMocks.refreshContentIndex).toHaveBeenCalledWith({
      scope: "reading",
      wait: false,
    });
    expect(sourcesScreenMocks.getContentIndexStatus).toHaveBeenCalledWith({
      scope: "reading",
    });
  });

  it("waits for both a slow index status and its shelf refresh before polling again", async () => {
    vi.useFakeTimers();
    let resolveStatus!: (value: { status: string }) => void;
    sourcesScreenMocks.getContentIndexStatus.mockImplementation(
      () =>
        new Promise((done) => {
          resolveStatus = done;
        }),
    );
    await renderSourcesScreen();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_000);
    });
    expect(sourcesScreenMocks.getContentIndexStatus).toHaveBeenCalledTimes(1);
    const shelfWaiters: Array<(value: { sources: [] }) => void> = [];
    sourcesScreenMocks.getLocalSourceLibrary.mockImplementation(
      () =>
        new Promise((done) => {
          shelfWaiters.push(done);
        }),
    );
    await act(async () => {
      resolveStatus({ status: "running" });
    });
    const shelfCalls =
      sourcesScreenMocks.getLocalSourceLibrary.mock.calls.length;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(9_000);
    });
    expect(sourcesScreenMocks.getContentIndexStatus).toHaveBeenCalledTimes(1);
    expect(sourcesScreenMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(
      shelfCalls,
    );
    await act(async () => {
      // Directory and explicit page refresh independently. Resolve every held
      // request, including a page admitted after the directory finishes.
      sourcesScreenMocks.getLocalSourceLibrary.mockResolvedValue({
        sources: [],
      });
      shelfWaiters.forEach((done) => done({ sources: [] }));
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(sourcesScreenMocks.getContentIndexStatus).toHaveBeenCalledTimes(2);
  });

  it("does not immediately restart reading index polling while the indexer is running", async () => {
    vi.useFakeTimers();
    sourcesScreenMocks.getContentIndexStatus.mockResolvedValue({
      status: "running",
    });
    sourcesScreenMocks.getLocalSourceLibrary.mockResolvedValue({
      schema_version: "1.0",
      sources: [
        {
          source_db_id: 1,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Reading Library",
          summary: "Local EPUB books",
          cover_url: null,
          items: [
            {
              item_db_id: 101,
              item_id: "book-one",
              title: "Book One",
              item_type: "book",
              cover_url: null,
              cover: null,
              summary: null,
              index_status: "indexing",
              mode_capabilities: {
                reading: "native",
                sentence_study: "derivable",
              },
              resources: {},
              published_at: null,
              updated_at: "2026-01-01T00:00:00Z",
            },
          ],
        },
      ],
    });

    await renderSourcesScreen();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(sourcesScreenMocks.getContentIndexStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(2999);
      await Promise.resolve();
    });
    expect(sourcesScreenMocks.getContentIndexStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(sourcesScreenMocks.getContentIndexStatus).toHaveBeenCalledTimes(2);
  });

  it("starts reading index polling when the backend indexer is already running", async () => {
    vi.useFakeTimers();
    sourcesScreenMocks.getContentIndexStatus.mockResolvedValue({
      status: "running",
    });
    sourcesScreenMocks.getLocalSourceLibrary.mockResolvedValue({
      schema_version: "1.0",
      sources: [
        {
          source_db_id: 1,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Reading Library",
          summary: "Local EPUB books",
          cover_url: null,
          items: [
            {
              item_db_id: 101,
              item_id: "book-one",
              title: "Book One",
              item_type: "book",
              cover_url: null,
              cover: null,
              summary: null,
              index_status: "indexed",
              mode_capabilities: {
                reading: "native",
                sentence_study: "native",
              },
              resources: {},
              published_at: null,
              updated_at: "2026-01-01T00:00:00Z",
            },
          ],
        },
      ],
    });

    await renderSourcesScreen();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(sourcesScreenMocks.getContentIndexStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(2999);
      await Promise.resolve();
    });
    expect(sourcesScreenMocks.getContentIndexStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(1);
      await Promise.resolve();
    });
    expect(sourcesScreenMocks.getContentIndexStatus).toHaveBeenCalledTimes(2);
  });

  it("stops reading index polling when the Books Library loses focus", async () => {
    vi.useFakeTimers();
    sourcesScreenMocks.getContentIndexStatus.mockResolvedValue({
      status: "running",
    });
    sourcesScreenMocks.getLocalSourceLibrary.mockResolvedValue({
      schema_version: "1.0",
      sources: [
        {
          source_db_id: 1,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Reading Library",
          summary: "Local EPUB books",
          cover_url: null,
          items: [
            {
              item_db_id: 101,
              item_id: "book-one",
              title: "Book One",
              item_type: "book",
              cover_url: null,
              cover: null,
              summary: null,
              index_status: "indexed",
              mode_capabilities: {
                reading: "native",
                sentence_study: "native",
              },
              resources: {},
              published_at: null,
              updated_at: "2026-01-01T00:00:00Z",
            },
          ],
        },
      ],
    });

    await renderSourcesScreen();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(sourcesScreenMocks.getContentIndexStatus).toHaveBeenCalledTimes(1);

    const cleanup = sourcesScreenMocks.focusEffectCleanups.at(-1);
    expect(cleanup).toBeTruthy();
    await act(async () => {
      cleanup?.();
      await Promise.resolve();
    });

    await act(async () => {
      vi.advanceTimersByTime(3000);
      await Promise.resolve();
    });
    expect(sourcesScreenMocks.getContentIndexStatus).toHaveBeenCalledTimes(1);
  });

  it("stops reading index polling when backend status is idle despite stale pending shelf items", async () => {
    vi.useFakeTimers();
    sourcesScreenMocks.getContentIndexStatus.mockResolvedValue({
      status: "idle",
    });
    sourcesScreenMocks.getLocalSourceLibrary.mockResolvedValue({
      schema_version: "1.0",
      sources: [
        {
          source_db_id: 1,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Reading Library",
          summary: "Local EPUB books",
          cover_url: null,
          items: [
            {
              item_db_id: 101,
              item_id: "book-one",
              title: "Book One",
              item_type: "book",
              cover_url: null,
              cover: null,
              summary: null,
              index_status: "indexing",
              mode_capabilities: {
                reading: "native",
                sentence_study: "derivable",
              },
              resources: {},
              published_at: null,
              updated_at: "2026-01-01T00:00:00Z",
            },
          ],
        },
      ],
    });

    await renderSourcesScreen();
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(sourcesScreenMocks.getContentIndexStatus).toHaveBeenCalledTimes(1);

    await act(async () => {
      vi.advanceTimersByTime(3000);
      await Promise.resolve();
    });
    expect(sourcesScreenMocks.getContentIndexStatus).toHaveBeenCalledTimes(1);
  });

  it("preserves backend shelf order for local books", async () => {
    sourcesScreenMocks.getLocalSourceLibrary.mockResolvedValue({
      schema_version: "1.0",
      sources: [
        {
          source_db_id: 1,
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Reading Library",
          summary: "Local EPUB books",
          cover_url: null,
          item_count: 3,
          items_limit: null,
          items_offset: 0,
          has_more_items: false,
          library_collections: [],
          items: [
            {
              item_db_id: 81,
              item_id: "pdf-book",
              title: "PDF Book",
              item_type: "book",
              cover_url: null,
              cover: null,
              summary: null,
              index_status: "pending_materialization",
              mode_capabilities: {
                reading: "unsupported",
                sentence_study: "unsupported",
              },
              resources: {},
              source_format: "pdf",
              published_at: null,
              updated_at: "2026-01-01T00:00:00Z",
            },
            {
              item_db_id: 82,
              item_id: "ready-book",
              title: "Ready Book",
              item_type: "book",
              cover_url: null,
              cover: null,
              summary: null,
              index_status: "indexed",
              mode_capabilities: {
                reading: "native",
                sentence_study: "native",
              },
              resources: {},
              published_at: null,
              updated_at: "2026-01-02T00:00:00Z",
            },
            {
              item_db_id: 83,
              item_id: "drm-book",
              title: "DRM Book",
              item_type: "book",
              cover_url: null,
              cover: null,
              summary: null,
              index_error: "ebook-convert failed: DRMError",
              index_status: "failed",
              mode_capabilities: {
                reading: "native",
                sentence_study: "native",
              },
              resources: {},
              source_format: "azw3",
              published_at: null,
              updated_at: "2026-01-03T00:00:00Z",
            },
          ],
        },
      ],
    });

    await renderSourcesScreen();

    const itemButtons = screen
      .UNSAFE_getAllByType(Pressable)
      .map((node) => node.props.accessibilityLabel)
      .filter(
        (label) => typeof label === "string" && label.startsWith("Open "),
      );
    expect(itemButtons).toEqual([
      "Open PDF Book details",
      "Open Ready Book details",
      "Open DRM Book details",
    ]);
  });

  it("loads local shelf items in pages and keeps total counts stable", async () => {
    sourcesScreenMocks.getLocalSourceLibrary
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_db_id: 1,
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Reading Library",
            summary: "Local EPUB books",
            cover_url: null,
            item_count: 236,
            items_limit: 0,
            items_offset: 0,
            has_more_items: true,
            library_collections: [
              {
                collection_db_id: 91,
                collection_key: "manual:english",
                title: "English",
                summary: "Local / English",
                item_count: 12,
                origin: "manual",
                pinned_home: false,
                home_sort_order: null,
                match_rules: {
                  folder_keys: ["Local/English"],
                  folder_prefixes: [],
                },
              },
            ],
            items: [],
          },
        ],
      })
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_db_id: 1,
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Reading Library",
            summary: "Local EPUB books",
            cover_url: null,
            item_count: 236,
            items_limit: 36,
            items_offset: 0,
            has_more_items: true,
            library_collections: [],
            items: [
              {
                item_db_id: 101,
                item_id: "book-one",
                title: "Book One",
                item_type: "book",
                cover_url: null,
                cover: null,
                summary: null,
                mode_capabilities: { reading: "native" },
                resources: {},
                published_at: null,
                updated_at: "2026-01-01T00:00:00Z",
              },
              {
                item_db_id: 102,
                item_id: "blocked-book",
                title: "Blocked Book",
                item_type: "book",
                cover_url: null,
                cover: null,
                summary: null,
                index_error: "DRM blocked",
                index_status: "failed",
                mode_capabilities: { reading: "native" },
                resources: {},
                published_at: null,
                updated_at: "2026-01-01T00:00:00Z",
              },
            ],
          },
        ],
      })
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_db_id: 1,
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Reading Library",
            summary: "Local EPUB books",
            cover_url: null,
            item_count: 236,
            items_limit: 36,
            items_offset: 2,
            has_more_items: false,
            library_collections: [],
            items: [
              {
                item_db_id: 103,
                item_id: "book-two",
                title: "Book Two",
                item_type: "book",
                cover_url: null,
                cover: null,
                summary: null,
                mode_capabilities: { reading: "native" },
                resources: {},
                published_at: null,
                updated_at: "2026-01-02T00:00:00Z",
              },
            ],
          },
        ],
      });

    await renderSourcesScreen();

    expect(sourcesScreenMocks.getLocalSourceLibrary).toHaveBeenNthCalledWith(
      1,
      {
        itemsLimit: 0,
      },
    );
    expect(sourcesScreenMocks.getLocalSourceLibrary).toHaveBeenNthCalledWith(
      2,
      {
        collectionKey: null,
        itemsLimit: 36,
        itemsOffset: 0,
        sourceId: "builtin:reading:local",
      },
    );
    expect(screen.getByLabelText("All collections, 236 items")).toBeTruthy();
    expect(screen.getByLabelText("Open Book One details")).toBeTruthy();
    expect(screen.getByLabelText("Open Blocked Book details")).toBeTruthy();
    expect(screen.getByTestId("source-shelf-grid").type).toBe("LegendList");

    fireEvent(screen.getByTestId("source-shelf-grid"), "onEndReached");
    await act(async () => {
      await Promise.resolve();
      await Promise.resolve();
    });

    expect(sourcesScreenMocks.getLocalSourceLibrary).toHaveBeenNthCalledWith(
      3,
      {
        collectionKey: null,
        itemsLimit: 36,
        itemsOffset: 2,
        sourceId: "builtin:reading:local",
      },
    );
    const itemButtons = screen
      .UNSAFE_getAllByType(Pressable)
      .map((node) => node.props.accessibilityLabel)
      .filter(
        (label) => typeof label === "string" && label.startsWith("Open "),
      );
    expect(itemButtons).toEqual([
      "Open Book One details",
      "Open Blocked Book details",
      "Open Book Two details",
    ]);
  });

  it("uses hardware back to leave book detail before route navigation", async () => {
    await renderSourcesScreen();

    fireEvent.press(screen.getByLabelText("Open Book One details"));

    const latestBackHandlerCall =
      sourcesScreenMocks.useNavBackHandler.mock.calls.at(-1)?.[0];
    expect(latestBackHandlerCall).toMatchObject({ enabled: true });

    act(() => {
      latestBackHandlerCall.onBack();
    });

    expect(screen.queryByText("Study Modes")).toBeNull();
    expect(screen.getByTestId("source-shelf-grid")).toBeTruthy();
    expect(screen.getByText("Book One")).toBeTruthy();
    expect(sourcesScreenMocks.back).not.toHaveBeenCalled();
  });

  it("restores the shelf scroll offset after returning from item details", async () => {
    await renderSourcesScreen();

    const shelf = screen.getByTestId("source-shelf-grid");
    fireEvent(shelf, "onScroll", {
      nativeEvent: { contentOffset: { y: 1800 } },
    });
    sourcesScreenMocks.legendListScrollState.scroll = 1800;
    fireEvent.press(screen.getByLabelText("Open Book One details"));
    expect(screen.getByLabelText("Back to Library")).toBeTruthy();
    expect(screen.queryByText("Back to Library")).toBeNull();

    fireEvent.press(screen.getByLabelText("Back to Library"));

    expect(screen.getByTestId("source-shelf-grid")).toBe(shelf);
    expect(shelf.props.initialScrollOffset).toBeUndefined();
    expect(sourcesScreenMocks.legendListScrollToOffset).toHaveBeenCalledWith({
      animated: false,
      offset: 1800,
    });
  });

  it("captures the current list scroll from LegendList when opening item details", async () => {
    await renderSourcesScreen();

    const shelf = screen.getByTestId("source-shelf-grid");
    sourcesScreenMocks.legendListScrollState.scroll = 1750;
    fireEvent.press(screen.getByLabelText("Open Book One details"));
    expect(screen.getByLabelText("Back to Library")).toBeTruthy();
    expect(screen.queryByText("Back to Library")).toBeNull();

    fireEvent.press(screen.getByLabelText("Back to Library"));

    expect(screen.getByTestId("source-shelf-grid")).toBe(shelf);
    expect(shelf.props.initialScrollOffset).toBeUndefined();
    expect(sourcesScreenMocks.legendListScrollToOffset).toHaveBeenCalledWith({
      animated: false,
      offset: 1750,
    });
  });

  it("restores eligible books before all remote validations finish after the Query runtime restarts", async () => {
    const first = renderWithProviders(<SourcesScreen hideBack />);
    await waitFor(() => expect(screen.getByText("Book One")).toBeTruthy());
    first.unmount();
    cacheFixture.queries.dispose();
    cacheFixture.queries = createClientReadQueryClient(cacheFixture.cache);
    cacheFixture.nowOffset = 61_000;
    const pending: Array<(response: Response) => void> = [];
    cacheFixture.request
      .mockReset()
      .mockImplementation(
        () => new Promise<Response>((done) => pending.push(done)),
      );

    await renderSourcesScreen();
    expect(screen.getByText("Book One")).toBeTruthy();
    expect(pending).toHaveLength(3);
    expect(screen.queryAllByRole("progressbar")).toHaveLength(0);

    await act(async () => {
      pending.forEach((done) => done(new Response(null, { status: 403 })));
    });
    expect(screen.queryByText("Book One")).toBeNull();
    expect(screen.getByLabelText("Try again")).toBeTruthy();
    await act(async () => {
      await new Promise((done) => setTimeout(done, 500));
    });
    expect(cacheFixture.request).toHaveBeenCalledTimes(3);

    installLibraryFixtureTransport();
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Try again"));
    });
    expect(screen.getByText("Book One")).toBeTruthy();
  });

  it("keeps valid books on transient refresh failure and retries only when requested", async () => {
    const first = renderWithProviders(<SourcesScreen hideBack />);
    await waitFor(() => expect(screen.getByText("Book One")).toBeTruthy());
    first.unmount();
    cacheFixture.queries.dispose();
    cacheFixture.queries = createClientReadQueryClient(cacheFixture.cache);
    cacheFixture.nowOffset = 61_000;
    cacheFixture.request
      .mockReset()
      .mockRejectedValue(new TypeError("private-host unavailable"));
    await renderSourcesScreen();
    expect(screen.getByText("Book One")).toBeTruthy();
    expect(screen.queryByText(/private-host/)).toBeNull();
    expect(screen.queryByLabelText("Try again")).toBeNull();
    expect(screen.queryByText(/couldn't refresh your shelf/)).toBeNull();
    expect(getActiveNativeNotice()).toBeNull();
    await act(async () => {
      fireEvent(screen.getByTestId("source-shelf-grid"), "onEndReached");
      await new Promise((done) => setTimeout(done, 500));
    });
    expect(cacheFixture.request).toHaveBeenCalledTimes(3);
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Refresh"));
    });
    expect(getActiveNativeNotice()?.message).toEqual(
      message("common:refreshFailures.library"),
    );
    expect(getActiveNativeNotice()?.placement).toBe("bottom");
    expect(screen.getByText("Book One")).toBeTruthy();
    expect(screen.queryByLabelText("Try again")).toBeNull();
    resetNativeNoticesForTests();
  });

  it("does not restore another backend's books for the same user ID", async () => {
    const first = renderWithProviders(<SourcesScreen hideBack />);
    await waitFor(() => expect(screen.getByText("Book One")).toBeTruthy());
    first.unmount();
    cacheFixture.cache.setScope("source-library:user-a:server-b");
    const pending: Array<(response: Response) => void> = [];
    cacheFixture.request.mockImplementation(
      () => new Promise<Response>((done) => pending.push(done)),
    );

    await renderSourcesScreen();

    expect(screen.queryByText("Book One")).toBeNull();
    expect(screen.getAllByText("Books").length).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("progressbar", { name: "Loading shelf items…" }),
    ).toHaveLength(2);
    installLibraryFixtureTransport();
    await act(async () => {
      pending.forEach((done) => done(Response.json(localLibrary)));
    });
    expect(screen.getByLabelText("Open Book One details")).toBeTruthy();
    expect(screen.queryByText("Audio One")).toBeNull();
    expect(screen.queryByText("Comic One")).toBeNull();
  });

  it("restores loaded shelf state and scroll offset after route remount", async () => {
    const first = renderWithProviders(<SourcesScreen hideBack />);
    await waitFor(() => expect(screen.getByText("Book One")).toBeTruthy());
    first.unmount();
    setSourcesScreenShelfSessionForTest({
      accountScopeKey: "source-library:user-a:server-a",
      activeLibraryCollectionKey: null,
      scrollOffset: 2200,
    });

    sourcesScreenMocks.getLocalSourceLibrary.mockClear();
    const rendered = renderWithProviders(<SourcesScreen hideBack />);

    expect(rendered.getByText("Book One")).toBeTruthy();
    expect(
      rendered.getByTestId("source-shelf-grid").props.initialScrollOffset,
    ).toBe(2200);
    await waitFor(() => {
      expect(sourcesScreenMocks.legendListScrollToOffset).toHaveBeenCalledWith({
        animated: false,
        offset: 2200,
      });
    });
    expect(sourcesScreenMocks.getLocalSourceLibrary).not.toHaveBeenCalled();
  });
});
// Assert the screen's URI/header contracts here. CachedCoverImage.test.tsx uses
// the real shared model for local-first rendering, scope and denial behavior.
vi.mock("../../../components/CachedCoverImage", async () => ({
  CachedCoverImage: (await import("expo-image")).Image,
}));
