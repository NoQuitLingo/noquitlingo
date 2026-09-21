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
  resetSourcesScreenShelfSession,
  setSourcesScreenShelfSessionForTest,
  SourcesScreen,
} from "./SourcesScreen";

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
  getLocalSourceLibrary: vi.fn(),
  legendListScrollState: { scroll: 0 },
  legendListScrollToOffset: vi.fn(),
  openItem: vi.fn(),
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
  return {
    ...base,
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
    captureRuntimeGuard: () => () => true,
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

describe("SourcesScreen local library", () => {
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
    sourcesScreenMocks.getLocalSourceLibrary.mockReset();
    sourcesScreenMocks.getLocalSourceLibrary.mockResolvedValue(localLibrary);
    sourcesScreenMocks.legendListScrollState.scroll = 0;
    sourcesScreenMocks.legendListScrollToOffset.mockReset();
    sourcesScreenMocks.openItem.mockReset();
    sourcesScreenMocks.openItem.mockResolvedValue({
      path: "/player/audiobook/audio-one",
      query: {},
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

  it("shows usable Books, Comics and Audio navigation before the first directory response", async () => {
    let resolveDirectory!: (value: typeof localLibrary) => void;
    sourcesScreenMocks.getLocalSourceLibrary.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          resolveDirectory = resolve;
        }),
    );

    await renderSourcesScreen();

    expect(screen.getByLabelText("Books")).toBeTruthy();
    expect(screen.getByLabelText("Comics")).toBeTruthy();
    expect(screen.getByLabelText("Audio")).toBeTruthy();
    fireEvent.press(screen.getByLabelText("Comics"));
    expect(
      screen.getByLabelText("Comics").props.accessibilityState.selected,
    ).toBe(true);

    await act(async () => resolveDirectory(localLibrary));
    await waitFor(() =>
      expect(screen.getByLabelText("Open Comic One")).toBeTruthy(),
    );
    expect(screen.queryByText("Book One")).toBeNull();
  });

  it("offers the same organizer on Books, Comics and Audio", async () => {
    await renderSourcesScreen();
    await waitFor(() => expect(screen.getByText("Book One")).toBeTruthy());
    expect(
      screen.UNSAFE_getByType(LibraryCollectionOrganizer).props.source
        .source_id,
    ).toBe("builtin:reading:local");
    fireEvent.press(screen.getByLabelText("Comics shelf, 1 item"));
    await waitFor(() =>
      expect(
        screen.UNSAFE_getByType(LibraryCollectionOrganizer).props.source
          .source_id,
      ).toBe("builtin:visual-reading:local"),
    );
    fireEvent.press(screen.getByLabelText("Audio shelf, 1 item"));
    await waitFor(() =>
      expect(
        screen.UNSAFE_getByType(LibraryCollectionOrganizer).props.source
          .source_id,
      ).toBe("builtin:audiobook:local"),
    );
  });

  it("opens the global upload picker from the Sources header", async () => {
    await renderSourcesScreen();

    fireEvent.press(screen.getByLabelText("Add files"));

    expect(sourcesScreenMocks.chooseContentUploadFiles).toHaveBeenCalledOnce();
  });

  it("refreshes only the visible cover shelf after an upload batch completes", async () => {
    await renderSourcesScreen();
    await waitFor(() => expect(screen.getByText("Book One")).toBeTruthy());

    const readingSource = localLibrary.sources[0]!;
    const uploadedBook = {
      ...readingSource.items[0]!,
      item_db_id: 818,
      item_id: "uploaded-book",
      title: "Uploaded Book",
    };
    const requestedPaths: string[] = [];
    let finishRefresh!: (response: Response) => void;
    cacheFixture.request.mockImplementation(
      (path: string) =>
        new Promise<Response>((resolve) => {
          requestedPaths.push(path);
          finishRefresh = resolve;
        }),
    );

    act(() => {
      notifyContentUploadBatchCompleted("source-library:user-a:server-a");
    });

    await waitFor(() => expect(requestedPaths).toHaveLength(1));
    expect(requestedPaths[0]).toContain("source_id=builtin%3Areading%3Alocal");
    expect(screen.getByLabelText("Books shelf, 2 items")).toBeTruthy();
    expect(screen.getByText("Book One")).toBeTruthy();
    expect(screen.queryByText("Uploaded Book")).toBeNull();

    await act(async () => {
      finishRefresh(
        Response.json({
          sources: [
            {
              ...readingSource,
              items: [uploadedBook, ...readingSource.items],
              item_count: readingSource.items.length + 1,
              items_limit: 36,
              items_offset: 0,
              has_more_items: false,
            },
          ],
        }),
      );
    });

    await waitFor(() => expect(screen.getByText("Uploaded Book")).toBeTruthy());
    expect(screen.getByLabelText("Books shelf, 2 items")).toBeTruthy();
    expect(requestedPaths.every((path) => path.includes("source_id="))).toBe(
      true,
    );
  });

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

  it("pages sources from a shared row gesture with stable two-line title slots", async () => {
    await renderSourcesScreen();

    const bookPressable = screen.getByLabelText("Open Book One details");
    let coverGestureSurface = bookPressable.parent;
    while (coverGestureSurface && !coverGestureSurface.props.gesture) {
      coverGestureSurface = coverGestureSurface.parent;
    }
    let siblingGestureSurface = screen.getByLabelText(
      "Open PDF One details",
    ).parent;
    while (siblingGestureSurface && !siblingGestureSurface.props.gesture) {
      siblingGestureSurface = siblingGestureSurface.parent;
    }

    expect(coverGestureSurface).toBeTruthy();
    expect(
      siblingGestureSurface?.props.gesture ===
        coverGestureSurface?.props.gesture,
    ).toBe(true);
    expect(flattenStyle(coverGestureSurface?.props.style)).toMatchObject({
      flexDirection: "row",
    });
    expect(
      flattenStyle(screen.getByText("Book One").props.style),
    ).toMatchObject({
      lineHeight: 20,
      minHeight: 40,
    });
    const coverPanGesture = coverGestureSurface?.props.gesture as {
      __calls: Array<{ method: string; args: unknown[] }>;
      __handlers: {
        onEnd: (event: {
          translationX: number;
          translationY: number;
          velocityX: number;
        }) => void;
      };
      __type: string;
    };
    expect(coverPanGesture.__type).toBe("Pan");
    expect(
      coverPanGesture.__calls.find(({ method }) => method === "activeOffsetX")
        ?.args,
    ).toEqual([[-7, 7]]);
    expect(
      coverPanGesture.__calls.find(({ method }) => method === "failOffsetY")
        ?.args,
    ).toEqual([[-28, 28]]);
    expect(
      coverPanGesture.__calls.find(
        ({ method }) => method === "shouldCancelWhenOutside",
      )?.args,
    ).toEqual([false]);

    act(() => {
      coverPanGesture.__handlers.onEnd({
        translationX: -80,
        translationY: 96,
        velocityX: -640,
      });
    });
    expect(screen.getByText("Book One")).toBeTruthy();
    expect(screen.queryByText("Comic One")).toBeNull();

    act(() => {
      coverPanGesture.__handlers.onEnd({
        translationX: -30,
        translationY: 7,
        velocityX: -350,
      });
    });

    expect((await screen.findAllByText("Comic One")).length).toBeGreaterThan(0);
  });

  it("switches active local sources and opens shelf item modes", async () => {
    await renderSourcesScreen();

    expect(screen.queryByText("Reading Library")).toBeNull();
    expect(screen.getByText("Book One")).toBeTruthy();

    const booksShelf = screen.getByLabelText("Books shelf, 2 items");
    expect(booksShelf).toBeTruthy();
    expect(booksShelf.props.accessibilityRole).toBe("button");
    expect(screen.getByLabelText("Comics shelf, 1 item")).toBeTruthy();
    expect(screen.queryByLabelText(/PDFs shelf/i)).toBeNull();
    expect(screen.getByLabelText("Audio shelf, 1 item")).toBeTruthy();
    expect(screen.queryByText(/ready/i)).toBeNull();

    expect(screen.getAllByText("PDF One").length).toBeGreaterThan(0);
    fireEvent.press(screen.getByLabelText("Open PDF One details"));
    expect(screen.getByLabelText("Back to Library")).toBeTruthy();
    expect(screen.queryByText("Back to Library")).toBeNull();
    expect(screen.getByText("Study Modes")).toBeTruthy();
    expect(screen.queryByText("Sentence Study")).toBeNull();
    fireEvent.press(screen.getByText("Reading"));
    expect(sourcesScreenMocks.openItem).not.toHaveBeenCalledWith(
      404,
      expect.anything(),
    );
    expect(sourcesScreenMocks.push).toHaveBeenCalledWith("/pdf/pdf-one");
    fireEvent.press(screen.getByLabelText("Back to Library"));

    fireEvent.press(screen.getByLabelText("Comics shelf, 1 item"));
    expect((await screen.findAllByText("Comic One")).length).toBeGreaterThan(0);
    fireEvent.press(screen.getByLabelText("Open Comic One"));
    expect(sourcesScreenMocks.openItem).not.toHaveBeenCalledWith(
      303,
      expect.anything(),
    );
    expect(sourcesScreenMocks.push).toHaveBeenCalledWith("/comic/comic-one");
    expect(screen.queryByText("Study Modes")).toBeNull();

    fireEvent.press(screen.getByLabelText("Audio shelf, 1 item"));

    expect((await screen.findAllByText("Audio One")).length).toBeGreaterThan(0);
    expect(
      screen.getByLabelText("Generated cover for Audio One, Audio"),
    ).toBeTruthy();
    expect(screen.queryByText("Open In")).toBeNull();

    fireEvent.press(await screen.findByLabelText("Open Audio One details"));
    expect(screen.getByLabelText("Back to Library")).toBeTruthy();
    expect(screen.queryByText("Back to Library")).toBeNull();
    expect(screen.getByText("Study Modes")).toBeTruthy();
    fireEvent.press(screen.getByText("Casual Listening"));

    await act(async () => {
      await Promise.resolve();
    });

    expect(sourcesScreenMocks.openItem).toHaveBeenCalledWith(
      202,
      "audiobook_casual",
    );
    expect(sourcesScreenMocks.push).toHaveBeenCalledWith(
      "/player/audiobook/audio-one",
    );
    expect(
      activityProbe
        .getContext()
        .recent.filter((entry) => entry.type === "library.item_opened.v1"),
    ).toHaveLength(3);

    sourcesScreenMocks.openItem.mockRejectedValueOnce(
      new Error("open rejected"),
    );
    fireEvent.press(screen.getByText("Casual Listening"));
    await act(async () => {
      await Promise.resolve();
    });
    expect(
      activityProbe
        .getContext()
        .recent.filter((entry) => entry.type === "library.item_opened.v1"),
    ).toHaveLength(3);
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

  it("does not arm LegendList initial-scroll state while an adjacent shelf hydrates", async () => {
    const pagedLibrary = {
      ...localLibrary,
      sources: localLibrary.sources.map((source) => ({
        ...source,
        has_more_items: true,
        item_count: source.items.length,
        items: [],
      })),
    };
    let resolveComicShelf!: (value: typeof localLibrary) => void;
    sourcesScreenMocks.getLocalSourceLibrary
      .mockResolvedValueOnce(pagedLibrary)
      .mockResolvedValueOnce({
        ...localLibrary,
        sources: [{ ...localLibrary.sources[0], has_more_items: false }],
      })
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveComicShelf = resolve;
          }),
      );

    await renderSourcesScreen();
    await waitFor(() => expect(screen.getByText("Book One")).toBeTruthy());
    expect(
      screen.getByTestId("source-shelf-grid").props.initialScrollOffset,
    ).toBeUndefined();

    fireEvent.press(screen.getByLabelText("Comics shelf, 1 item"));

    await waitFor(() =>
      expect(sourcesScreenMocks.getLocalSourceLibrary).toHaveBeenNthCalledWith(
        3,
        {
          collectionKey: null,
          itemsLimit: 36,
          itemsOffset: 0,
          sourceId: "builtin:visual-reading:local",
        },
      ),
    );
    expect(screen.queryByText("Book One")).toBeNull();
    expect(screen.getByTestId("source-shelf-grid").props.extraData).toBe(
      JSON.stringify(["builtin:visual-reading:local", null]),
    );

    await act(async () => {
      resolveComicShelf({
        ...localLibrary,
        sources: [{ ...localLibrary.sources[1], has_more_items: false }],
      });
    });
    await waitFor(() =>
      expect(screen.getAllByText("Comic One").length).toBeGreaterThan(0),
    );
    expect(
      screen.getByTestId("source-shelf-grid").props.initialScrollOffset,
    ).toBeUndefined();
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

    fireEvent.press(screen.getByLabelText("Refresh Shelf"));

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
    let resolveShelf!: (value: { sources: [] }) => void;
    sourcesScreenMocks.getLocalSourceLibrary.mockImplementation(
      () =>
        new Promise((done) => {
          resolveShelf = done;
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
      resolveShelf({ sources: [] });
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

  it("stops reading index polling when the Sources tab loses focus", async () => {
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
    expect(screen.getByLabelText("Books shelf, 236 items")).toBeTruthy();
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

  it("uses hardware back to leave shelf detail before route navigation", async () => {
    await renderSourcesScreen();

    fireEvent.press(screen.getByLabelText("Audio shelf, 1 item"));
    fireEvent.press(await screen.findByLabelText("Open Audio One details"));

    const latestBackHandlerCall =
      sourcesScreenMocks.useNavBackHandler.mock.calls.at(-1)?.[0];
    expect(latestBackHandlerCall).toMatchObject({ enabled: true });

    act(() => {
      latestBackHandlerCall.onBack();
    });

    expect(screen.queryByText("Study Modes")).toBeNull();
    expect(screen.getByTestId("source-shelf-grid")).toBeTruthy();
    expect((await screen.findAllByText("Audio One")).length).toBeGreaterThan(0);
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
      fireEvent.press(screen.getByLabelText("Refresh Shelf"));
    });
    expect(getActiveNativeNotice()?.message).toEqual(
      message("common:refreshFailures.library"),
    );
    expect(getActiveNativeNotice()?.placement).toBe("bottom");
    expect(screen.getByText("Book One")).toBeTruthy();
    expect(screen.queryByLabelText("Try again")).toBeNull();
    resetNativeNoticesForTests();
  });

  it("does not restore another backend's books or navigation preferences for the same user ID", async () => {
    const first = renderWithProviders(<SourcesScreen hideBack />);
    await waitFor(() => expect(screen.getByText("Book One")).toBeTruthy());
    await act(async () => {
      fireEvent.press(screen.getByLabelText("Audio shelf, 1 item"));
    });
    expect(screen.getByLabelText("Open Audio One details")).toBeTruthy();
    first.unmount();
    cacheFixture.cache.setScope("source-library:user-a:server-b");
    const pending: Array<(response: Response) => void> = [];
    cacheFixture.request.mockImplementation(
      () => new Promise<Response>((done) => pending.push(done)),
    );
    await renderSourcesScreen();
    expect(screen.queryByText("Book One")).toBeNull();
    expect(screen.queryByText("Audio One")).toBeNull();
    expect(screen.getAllByText("Books").length).toBeGreaterThan(0);
    expect(
      screen.getAllByRole("progressbar", { name: "Loading shelf items…" }),
    ).toHaveLength(2);
    installLibraryFixtureTransport();
    await act(async () => {
      pending.forEach((done) => done(Response.json(localLibrary)));
    });
    expect(screen.getByLabelText("Open Book One details")).toBeTruthy();
    expect(screen.queryByLabelText("Open Audio One details")).toBeNull();
  });

  it("restores loaded shelf state and scroll offset after route remount", async () => {
    const first = renderWithProviders(<SourcesScreen hideBack />);
    await waitFor(() => expect(screen.getByText("Book One")).toBeTruthy());
    first.unmount();
    setSourcesScreenShelfSessionForTest({
      accountScopeKey: "source-library:user-a:server-a",
      activeLibraryCollectionKey: null,
      activeSourceId: "builtin:reading:local",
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
