import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MemoryRouter, useLocation } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createCurrentActivityTestProbe } from "@noquitlingo/shared/current-activity";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import { createClientReadQueryClient } from "@noquitlingo/shared";
import {
  authService,
  publishApiMutation,
  notifyContentUploadBatchCompleted,
  type LocalSourceLibrarySource,
  type SourceShelfItem,
} from "@noquitlingo/api";

import {
  createWebLocalFixture,
  type WebLocalFixture,
} from "../test/localDataFixture";
import {
  libraryPageLocalResource,
  synchronizeLibraryPage,
  registerLibraryPreparation,
} from "@noquitlingo/shared/local-data";
let business: WebLocalFixture;
let removePreparation: (() => void) | undefined;
const activityProbe = createCurrentActivityTestProbe();

import SourceLibraryPage, { LocalShelfDetail } from "./SourceLibraryView";
import { getWebI18nRuntime } from "../i18n/webI18n";
import { ToastProvider } from "../components/ui/Toast";
import { LibraryHubShell } from "../components/library/LibraryHubShell";
const SourceLibraryView = () => (
  <ToastProvider>
    <LibraryHubShell activeCategory="books">
      <SourceLibraryPage />
    </LibraryHubShell>
  </ToastProvider>
);
vi.mock(
  "../components/CachedImage",
  () => import("../test/uncachedImageViewMock"),
);

const sourcesApiMocks = vi.hoisted(() => ({
  getLocalSourceLibrary: vi.fn(),
  getContentIndexStatus: vi.fn(),
  openItem: vi.fn(),
  refreshContentIndex: vi.fn(),
}));

const routerMocks = vi.hoisted(() => ({
  navigate: vi.fn(),
}));
const contentUploadMocks = vi.hoisted(() => ({
  openFilePicker: vi.fn(),
}));
const cacheFixture = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  queries: null as unknown as ReturnType<typeof createClientReadQueryClient>,
  request: vi.fn(),
}));
vi.mock("../hooks/useAiPermissions", () => ({
  useAiFeaturePermission: () => ({
    canUse: () => true,
    request: async () => true,
  }),
}));
vi.mock("../context/GlobalContext", () => ({
  useGlobalState: () => ({
    state: { settings: { betaFeaturesEnabled: false } },
  }),
}));

vi.mock("../lib/webClientCache", () => ({
  getWebClientCache: () => cacheFixture.cache,
  getWebClientReadQueryClient: () => cacheFixture.queries.client,
}));
vi.mock("../api/auth", async (original) => ({
  ...(await original<typeof import("../api/auth")>()),
  authFetch: cacheFixture.request,
  apiPost: async (path: string, input: { mode: string }) => {
    const item = path.match(/^\/api\/shelf\/items\/(\d+)\/open$/);
    if (!item) throw new Error(`Unexpected source command: ${path}`);
    return sourcesApiMocks.openItem(Number(item[1]), input.mode);
  },
}));
vi.mock("../features/content-upload/ContentUploadExperience", () => ({
  useWebContentUploads: () => ({
    openFilePicker: contentUploadMocks.openFilePicker,
  }),
  WebContentUploadPickerButton: ({ onClick }: { onClick: () => void }) => (
    <button type="button" onClick={onClick}>
      Add files
    </button>
  ),
}));

// These presentation fixtures describe a full library state, including several
// pre-pagination fixtures with books inside itemsLimit: 0 responses. Serve the
// directory/state projections and first book page from that SAME fixture state.
// Raw HTTP timing/counts and persistence are covered separately by cache tests.
function shelfBook(
  item_db_id: number,
  item_id: string,
  title: string,
  overrides: Partial<SourceShelfItem> = {},
): SourceShelfItem {
  return {
    item_db_id,
    item_id,
    title,
    item_type: "book",
    mode_capabilities: { reading: "native" },
    ...overrides,
  };
}
function indexStatus(overrides: Record<string, unknown> = {}) {
  return {
    schema_version: "1.0",
    scope: "reading",
    status: "idle",
    rerun_requested: false,
    generation: 1,
    started_at: null,
    completed_at: null,
    last_error: null,
    stats: {},
    ...overrides,
  };
}

function installLibraryFixtureTransport() {
  type Library = { sources: LocalSourceLibrarySource[] };
  let metadata: Promise<Library> | null = null;
  let latest: Library | null = null;
  const savedPages = new Map<string, Library>();
  const synchronize = business.runtime.synchronize.bind(business.runtime);
  vi.spyOn(business.runtime, "synchronize").mockImplementation(
    (resource, refresh) => {
      if (resource.id === "library:directory" && refresh) {
        metadata = null;
        savedPages.clear();
      }
      return synchronize(resource, refresh);
    },
  );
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
          sourcesApiMocks.getLocalSourceLibrary({ itemsLimit: 0 }),
        ).then((value: Library) => {
          latest = normalize(value);
          savedPages.clear();
          return latest;
        });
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
      (!collectionKey || !source.has_more_items)
    ) {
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
    const pageKey = `${headKey}:${offset}`;
    if (savedPages.has(pageKey)) return Response.json(savedPages.get(pageKey));
    const result = normalize(
      await sourcesApiMocks.getLocalSourceLibrary({
        sourceId,
        collectionKey,
        itemsLimit: limit,
        itemsOffset: offset,
      }),
    );
    savedPages.set(pageKey, result);
    return Response.json(result);
  });
}

vi.mock("react-router-dom", async (importOriginal) => {
  const actual = await importOriginal<typeof import("react-router-dom")>();
  return {
    ...actual,
    useNavigate: () => routerMocks.navigate,
  };
});

vi.mock("../utils/sourceLibraryAdapter", async (original) => {
  const actual =
    await original<typeof import("../utils/sourceLibraryAdapter")>();
  return {
    ...actual,
    sourceLibraryAdapter: {
      ...actual.sourceLibraryAdapter,
      getLocalSourceLibrary: sourcesApiMocks.getLocalSourceLibrary,
      getContentIndexStatus: sourcesApiMocks.getContentIndexStatus,
      refreshContentIndex: sourcesApiMocks.refreshContentIndex,
    },
  };
});

vi.mock("../components/layout/AppTopNav", () => ({
  default: () => <nav aria-label="Primary navigation" />,
}));

const localReadingLibraryWithCollections = () => ({
  schema_version: "1.0",
  sources: [
    {
      source_id: "builtin:reading:local",
      source_type: "reading",
      title: "Local EPUB Library",
      summary: "Local books",
      library_collections: [
        {
          collection_db_id: 91,
          collection_key: "manual:english",
          title: "英语",
          summary: "自建 / 英语",
          item_count: 1,
          origin: "manual",
          pinned_home: false,
          home_sort_order: null,
          match_rules: {
            folder_keys: ["自建/英语"],
            folder_prefixes: [],
          },
        },
        {
          collection_db_id: 92,
          collection_key: "manual:ui-ux",
          title: "UI UX",
          summary: "自建 / UI UX",
          item_count: 1,
          origin: "manual",
          pinned_home: false,
          home_sort_order: null,
          match_rules: {
            folder_keys: ["自建/UI UX"],
            folder_prefixes: [],
          },
        },
      ],
      items: [
        shelfBook(21, "english-book", "English Book", {
          library_folder: {
            root_kind: "folder",
            folder_key: "自建/英语",
            rel_path: "自建/英语/english-book.epub",
            parent_dirs: ["自建", "英语"],
          },
        }),
        shelfBook(22, "ux-book", "UX Book", {
          library_folder: {
            root_kind: "folder",
            folder_key: "自建/UI UX",
            rel_path: "自建/UI UX/ux-book.epub",
            parent_dirs: ["自建", "UI UX"],
          },
        }),
      ],
    },
  ],
});

function LocationProbe() {
  const location = useLocation();
  return (
    <output data-testid="current-location">{`${location.pathname}${location.search}`}</output>
  );
}

describe("SourceLibraryView", () => {
  beforeEach(async () => {
    cacheFixture.cache = new ClientReadCache(createMemoryCacheStorage());
    cacheFixture.cache.setScope(
      createCacheScope("https://library.test", "account-a"),
    );
    authService.setSessionScope(cacheFixture.cache.getScope());
    business = await createWebLocalFixture(cacheFixture.cache);
    removePreparation = registerLibraryPreparation(
      business.runtime,
      cacheFixture.request,
    );
    cacheFixture.queries = createClientReadQueryClient(cacheFixture.cache);
    cacheFixture.request.mockReset();
    installLibraryFixtureTransport();
    activityProbe.clear();
    sourcesApiMocks.getLocalSourceLibrary.mockReset();
    sourcesApiMocks.getContentIndexStatus.mockReset();
    sourcesApiMocks.openItem.mockReset();
    sourcesApiMocks.refreshContentIndex.mockReset();
    routerMocks.navigate.mockReset();
    contentUploadMocks.openFilePicker.mockReset();

    sourcesApiMocks.getContentIndexStatus.mockResolvedValue(
      indexStatus({
        status: "idle",

        generation: 1,
        started_at: null,

        stats: {},
      }),
    );
    sourcesApiMocks.openItem.mockImplementation(async (_id, mode) => ({
      path: mode === "sentence_study" ? "/sentence-study" : "/reading",
      query: { book_id: "local-book" },
      canonical_source_id: "local-book",
      document_revision: "epub-v1",
    }));
    sourcesApiMocks.refreshContentIndex.mockResolvedValue({
      schema_version: "1.0",
      scope: "reading",
      scopes: ["reading"],
      wait: false,
      results: { reading: { status: "scheduled" } },
    });
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValue({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          items: [
            {
              item_db_id: 11,
              item_id: "local-book",
              content_revision: "epub-v1",
              title: "Local Book",
              item_type: "book",
              mode_capabilities: {
                reading: "native",
                sentence_study: "native",
              },
              resources: { native: [{ download_url: "/local-book.epub" }] },
            },
          ],
        },
        {
          source_id: "remote-reading",
          source_type: "reading",
          title: "Remote Reading",
          summary: "Remote books",
          items: [],
        },
        {
          source_id: "builtin:visual-reading:local",
          source_type: "visual-reading",
          title: "Local Comic Library",
          summary: "Local comics",
          items: [
            {
              item_db_id: 13,
              item_id: "comic-one",
              title: "Comic One",
              item_type: "comic_book",
              mode_capabilities: {},
            },
          ],
        },
        {
          source_id: "builtin:audiobook:local",
          source_type: "audiobook",
          title: "Audiobook Library",
          summary: "Local audiobooks",
          items: [
            {
              item_db_id: 12,
              item_id: "audio-book",
              title: "Audio Book",
              item_type: "audiobook_book",
              mode_capabilities: { audiobook_casual: "native" },
            },
          ],
        },
      ],
    });
  });

  afterEach(() => {
    removePreparation?.();
    business.dispose();
    cacheFixture.queries.dispose();
    cacheFixture.cache.dispose();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("opens the learning-content picker from the library header", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    await user.click(await screen.findByRole("button", { name: "Add files" }));

    expect(contentUploadMocks.openFilePicker).toHaveBeenCalledExactlyOnceWith(
      "reading",
    );
  });

  it("removes the exact Reading entry from details and clears the detail URL only after success", async () => {
    const user = userEvent.setup();
    const fixture = localReadingLibraryWithCollections();
    const item = fixture.sources[0].items[0];
    item.item_id = "reading / exact? edition";
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValue(fixture);
    let finish!: (response: Response) => void;
    const request = vi.spyOn(authService, "authFetch").mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    const invalidate = vi.spyOn(cacheFixture.cache, "invalidate");
    render(
      <MemoryRouter
        initialEntries={[
          "/library?collection=manual%3Aenglish&item_id=old-detail",
        ]}
      >
        <SourceLibraryView />
        <LocationProbe />
      </MemoryRouter>,
    );
    expect(
      screen.queryByRole("button", {
        name: "Remove English Book from your library",
      }),
    ).toBeNull();
    await user.click(
      await screen.findByRole("button", { name: "Open English Book details" }),
    );
    await user.click(
      screen.getByRole("button", {
        name: "Remove English Book from your library",
      }),
    );
    const t = getWebI18nRuntime().t.bind(getWebI18nRuntime());
    const dialog = screen.getByRole("dialog", {
      name: t("content:libraryRemoval.title"),
    });
    expect(within(dialog).getByText("English Book")).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(request).not.toHaveBeenCalled();
    expect(screen.getByRole("heading", { name: "English Book" })).toBeVisible();
    await user.click(
      screen.getByRole("button", {
        name: "Remove English Book from your library",
      }),
    );
    await user.click(
      screen.getByRole("button", { name: t("content:libraryRemoval.confirm") }),
    );
    expect(request).toHaveBeenCalledExactlyOnceWith(
      `/api/content/library-entries/reading/${encodeURIComponent(item.item_id)}`,
      { method: "DELETE", signal: expect.any(AbortSignal) },
    );
    expect(screen.getByRole("heading", { name: "English Book" })).toBeVisible();
    expect(screen.getByTestId("current-location").textContent).toContain(
      "item_id=old-detail",
    );
    await act(async () =>
      finish(
        Response.json({
          kind: "reading",
          item_id: item.item_id,
          status: "removed",
        }),
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { name: "Books" })).toBeVisible();
    expect(screen.getByTestId("current-location").textContent).toBe(
      "/library?collection=manual%3Aenglish",
    );
    // Transport owns invalidation. A successful action must not issue its own
    // second invalidation or a refresh that could become a mutation failure.
    expect(invalidate).not.toHaveBeenCalled();
    expect(sourcesApiMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(1);
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  it("does not clear a newer Books detail when an earlier removal completes", async () => {
    const user = userEvent.setup();
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValue(
      localReadingLibraryWithCollections(),
    );
    let finish!: (response: Response) => void;
    vi.spyOn(authService, "authFetch").mockImplementation(
      () =>
        new Promise<Response>((resolve) => {
          finish = resolve;
        }),
    );
    render(
      <MemoryRouter initialEntries={["/library?item_id=newer-detail"]}>
        <SourceLibraryView />
        <LocationProbe />
      </MemoryRouter>,
    );
    await user.click(
      await screen.findByRole("button", { name: "Open English Book details" }),
    );
    await user.click(
      screen.getByRole("button", {
        name: "Remove English Book from your library",
      }),
    );
    await user.click(
      screen.getByRole("button", {
        name: getWebI18nRuntime().t("content:libraryRemoval.confirm"),
      }),
    );
    // Simulate same-account navigation changing the detail while the modal's
    // request is unresolved. Browser history need not wait for a pending action.
    fireEvent.click(screen.getByRole("button", { name: /back to library/i }));
    fireEvent.click(
      screen.getByRole("button", { name: "Open UX Book details" }),
    );
    await act(async () =>
      finish(
        Response.json({
          kind: "reading",
          item_id: "english-book",
          status: "removed",
        }),
      ),
    );
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(screen.getByRole("heading", { name: "UX Book" })).toBeVisible();
    expect(screen.getByTestId("current-location").textContent).toBe(
      "/library?item_id=newer-detail",
    );
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  it("does not resurrect a removed detail when its exact database row is reimported", async () => {
    const user = userEvent.setup();
    const fixture = localReadingLibraryWithCollections();
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValue(fixture);
    vi.spyOn(authService, "authFetch").mockImplementation(async () => {
      // Model the transport's hard withdrawal before its mutation promise
      // resolves. The UI must not depend on the derived selected row surviving.
      sourcesApiMocks.getLocalSourceLibrary.mockResolvedValue({
        sources: [{ ...fixture.sources[0], items: [] }],
      });
      publishApiMutation(
        cacheFixture.cache.getScope()!,
        "DELETE",
        "/api/content/library-entries/reading/english-book",
      );
      await waitFor(async () => {
        const rows = await business.storage.query(
          cacheFixture.cache.getScope()!,
          { collection: "library-memberships", parent: "removed", limit: 10 },
        );
        expect(rows.records.some((row) => row.id === "removed:21")).toBe(true);
      });
      return Response.json({
        kind: "reading",
        item_id: "english-book",
        status: "removed",
      });
    });
    render(
      <MemoryRouter>
        <SourceLibraryView />
      </MemoryRouter>,
    );
    await user.click(
      await screen.findByRole("button", { name: "Open English Book details" }),
    );
    await user.click(
      screen.getByRole("button", {
        name: "Remove English Book from your library",
      }),
    );
    await user.click(
      screen.getByRole("button", {
        name: getWebI18nRuntime().t("content:libraryRemoval.confirm"),
      }),
    );
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValue(fixture);
    await act(async () => {
      notifyContentUploadBatchCompleted(cacheFixture.cache.getScope()!);
    });
    expect(
      await screen.findByRole("button", { name: "Open English Book details" }),
    ).toBeVisible();
    expect(screen.getByRole("heading", { name: "Books" })).toBeVisible();
    expect(
      screen.queryByRole("heading", { level: 1, name: "English Book" }),
    ).toBeNull();
  });

  it.each([
    { label: "plain text", item: { source_format: "plain_text" } },
    { label: "blank ID", item: { item_id: "   " } },
    { label: "wrong item type", item: { item_type: "comic_book" } },
    { label: "different source", item: {}, sourceId: "another-reading-source" },
  ])("does not offer account removal for $label", ({ item, sourceId }) => {
    render(
      <LocalShelfDetail
        activeSourceId={sourceId ?? "builtin:reading:local"}
        activeSourceType="reading"
        item={
          {
            item_db_id: 123,
            item_id: "stable-entry",
            item_type: "book",
            title: "Not removable",
            mode_capabilities: {},
            ...item,
          } as SourceShelfItem
        }
        onBack={vi.fn()}
        onOpen={vi.fn()}
        onRemove={vi.fn()}
      />,
    );
    expect(
      screen.queryByRole("button", {
        name: "Remove Not removable from your library",
      }),
    ).toBeNull();
  });

  it.each([
    undefined,
    "   ",
    "Local EPUB resource",
    "Local PDF resource",
    "Local book resource",
    "Local library item ready for learning.",
    "Local MOBI resource. Conversion to EPUB is required before reading.",
    "Local AZW resource. Conversion to EPUB is required before reading.",
    "Local AZW3 resource. Conversion to EPUB is required before reading.",
  ])("omits the placeholder or missing book summary %s", (summary) => {
    render(
      <LocalShelfDetail
        activeSourceType="reading"
        item={shelfBook(11, "book", "A Book", { summary })}
        onBack={vi.fn()}
        onOpen={vi.fn()}
      />,
    );
    const header = screen
      .getByRole("heading", { name: "A Book" })
      .closest("header")!;
    expect(within(header).queryByRole("paragraph")).not.toBeInTheDocument();
    expect(screen.queryByText("Select to start")).toBeNull();
    expect(screen.getByRole("button", { name: /Reading/i })).toBeVisible();
  });

  it("retains a real book summary", () => {
    render(
      <LocalShelfDetail
        activeSourceType="reading"
        item={shelfBook(11, "book", "A Book", {
          summary:
            "Local EPUB resources and the history of digital publishing.",
        })}
        onBack={vi.fn()}
        onOpen={vi.fn()}
      />,
    );
    expect(
      screen.getByText(
        "Local EPUB resources and the history of digital publishing.",
      ),
    ).toBeVisible();
  });

  it("hides private load details and offers an inline retry", async () => {
    const user = userEvent.setup();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    sourcesApiMocks.getLocalSourceLibrary.mockRejectedValueOnce(
      new Error("GET https://private.example/library?token=secret failed"),
    );

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "We couldn't load your books. Try again.",
    );
    expect(screen.queryByText(/private\.example|token=secret/i)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByRole("heading", { name: "Books" })).toBeVisible();
    expect(sourcesApiMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(2);
  });

  it.each(["clear", "retry"] as const)(
    "retires a failed search on %s",
    async (action) => {
      const user = userEvent.setup();
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      const shelfRead = business.storage.libraryPageSnapshot!.bind(
        business.storage,
      );
      let searchUnavailable = true;
      vi.spyOn(business.storage, "libraryPageSnapshot").mockImplementation(
        async (scope, query, signal) => {
          if (query.search && searchUnavailable)
            throw new Error("Search read failed");
          return shelfRead(scope, query, signal);
        },
      );
      render(
        <MemoryRouter initialEntries={["/library"]}>
          <SourceLibraryView />
        </MemoryRouter>,
      );
      expect((await screen.findAllByText("Local Book")).length).toBeGreaterThan(
        0,
      );
      await user.type(screen.getByRole("searchbox"), "Local");
      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent(
        "We couldn't search your shelf. Try again.",
      );
      expect(screen.queryByText("No matching books")).toBeNull();
      if (action === "retry") {
        searchUnavailable = false;
        await user.click(
          within(alert).getByRole("button", { name: "Try again" }),
        );
      } else {
        await user.click(
          screen.getByRole("button", { name: "Clear library search" }),
        );
      }
      expect((await screen.findAllByText("Local Book")).length).toBeGreaterThan(
        0,
      );
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    },
  );

  it("announces no matches and returns focus to the search when showing all books", async () => {
    const user = userEvent.setup();
    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    const search = await screen.findByRole("searchbox", {
      name: "Search books",
    });
    await user.type(search, "not a title on this shelf");
    const showAll = await screen.findByRole("button", {
      name: "Show all items",
    });
    expect(screen.getByRole("status")).toHaveTextContent("No matching books");
    await user.click(showAll);
    expect(search).toHaveValue("");
    expect(search).toHaveFocus();
    expect(
      await screen.findByRole("button", { name: "Open Local Book details" }),
    ).toBeVisible();
  });

  it("shows only Books and requests the fixed local reading shelf", async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect(await screen.findByRole("heading", { name: "Books" })).toBeVisible();
    expect(
      screen.queryByRole("button", { name: "Back" }),
    ).not.toBeInTheDocument();
    expect((await screen.findAllByText("Local Book")).length).toBeGreaterThan(
      0,
    );

    const categoryNav = screen.getByRole("navigation", { name: "Library" });
    expect(
      within(categoryNav)
        .getAllByRole("link")
        .map((link) => link.textContent),
    ).toEqual(["Books", "Audiobooks"]);
    expect(
      within(categoryNav).getByRole("link", { name: "Books" }),
    ).toHaveAttribute("aria-current", "page");
    expect(
      screen.queryByRole("group", { name: /source shelves/i }),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Remote Reading")).not.toBeInTheDocument();
    expect(screen.queryByText("Comic One")).not.toBeInTheDocument();
    expect(screen.queryByText("Audio Book")).not.toBeInTheDocument();
    const requestedShelfSourceIds = cacheFixture.request.mock.calls
      .map(([requestPath]) => new URL(requestPath, "https://fixture.test"))
      .filter(
        (url) =>
          url.pathname === "/api/content/local-source-library" &&
          url.searchParams.has("source_id"),
      )
      .map((url) => url.searchParams.get("source_id"));
    expect(requestedShelfSourceIds).toEqual(["builtin:reading:local"]);

    await user.click(screen.getByRole("button", { name: "Organize with AI" }));
    expect(
      screen.getByRole("dialog", { name: "Books: organize with AI" }),
    ).toBeVisible();
    await user.keyboard("{Escape}");

    await waitFor(() => {
      expect(activityProbe.getContext().ongoing.primary).toMatchObject({
        activity: "browsing",
        source: { sourceId: "web:source-library" },
        state: {
          type: "generic",
          kind: "browsing",
          data: {
            sourceId: "builtin:reading:local",
            sourceTitle: "Local EPUB Library",
            sourceType: "reading",
            visibleItems: [
              { id: "local-book", title: "Local Book", type: "book" },
            ],
          },
        },
      });
    });
  });

  it("opens a collection-style detail page from a library item", async () => {
    const user = userEvent.setup();

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText("Local Book")).length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByText("Open In")).not.toBeInTheDocument();
    expect(
      screen.queryByLabelText(/downloaded|local source/i),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("menuitem", { name: "Reading" }),
    ).not.toBeInTheDocument();

    await user.click(
      await screen.findByRole("button", { name: "Open Local Book details" }),
    );

    const backButton = screen.getByRole("button", {
      name: /back to library/i,
    });
    const detailHeader = screen
      .getByRole("heading", { name: "Local Book" })
      .closest("header");

    expect(backButton).toBeVisible();
    expect(backButton.closest("header")).toBeNull();
    expect(detailHeader).not.toBeNull();
    expect(
      within(detailHeader as HTMLElement).getByRole("heading", {
        name: "Local Book",
      }),
    ).toBeVisible();
    expect(
      screen.queryByText("Local library item ready for learning."),
    ).not.toBeInTheDocument();
    expect(screen.queryByText("Select to start")).not.toBeInTheDocument();
    expect(screen.queryByText("Back to Library")).not.toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Study Modes" })).toBeVisible();

    await user.click(screen.getByRole("button", { name: /Sentence Study/i }));

    expect(sourcesApiMocks.openItem).toHaveBeenCalledWith(11, "sentence_study");
    await waitFor(() =>
      expect(routerMocks.navigate).toHaveBeenCalledWith(
        "/sentence-study?book_id=local-book",
      ),
    );

    await user.click(backButton);

    expect(screen.getByRole("heading", { name: "Books" })).toBeVisible();
  });

  it.each([403, 404, 410])(
    "does not present a confirmed HTTP %s denial as an empty Books library",
    async (status) => {
      const view = render(
        <MemoryRouter>
          <SourceLibraryView />
        </MemoryRouter>,
      );
      await screen.findByRole("button", { name: "Open Local Book details" });
      cacheFixture.request.mockImplementation(
        async () => new Response(null, { status }),
      );
      fireEvent.click(screen.getByRole("button", { name: /refresh/i }));
      await screen.findByRole("button", { name: "Try again" });
      expect(screen.queryByText("Local Book")).toBeNull();
      expect(screen.queryByText("No books yet")).toBeNull();
      expect(screen.queryByText(/Add an EPUB or PDF/)).toBeNull();
      view.unmount();
      removePreparation?.();
      cacheFixture.queries.dispose();
      cacheFixture.cache.dispose();
      cacheFixture.cache = new ClientReadCache(createMemoryCacheStorage());
      cacheFixture.cache.setScope(
        createCacheScope("https://library.test", "account-a"),
      );
      await business.reopen(cacheFixture.cache, true);
      cacheFixture.queries = createClientReadQueryClient(cacheFixture.cache);
      render(
        <MemoryRouter>
          <SourceLibraryView />
        </MemoryRouter>,
      );
      await screen.findByRole("button", { name: "Try again" });
      expect(screen.queryByText("Local Book")).toBeNull();
      expect(screen.queryByText("No books yet")).toBeNull();
      expect(screen.queryByText(/Add an EPUB or PDF/)).toBeNull();
      installLibraryFixtureTransport();
      fireEvent.click(screen.getByRole("button", { name: "Try again" }));
      await screen.findByRole("button", { name: "Open Local Book details" });
      expect(screen.queryByText("No books yet")).toBeNull();
    },
  );

  it.each(["success", "failure"])(
    "ignores a retired book open (%s) after Back and reopening the same detail",
    async (outcome) => {
      const pending = Promise.withResolvers<{
        path: string;
        query: Record<string, string>;
      }>();
      sourcesApiMocks.openItem.mockReturnValueOnce(pending.promise);
      render(
        <MemoryRouter initialEntries={["/library"]}>
          <SourceLibraryView />
        </MemoryRouter>,
      );
      const openDetails = () =>
        screen.findByRole("button", { name: "Open Local Book details" });
      fireEvent.click(await openDetails());
      fireEvent.click(screen.getByRole("button", { name: /Sentence Study/i }));
      await waitFor(() =>
        expect(sourcesApiMocks.openItem).toHaveBeenCalledOnce(),
      );

      fireEvent.click(screen.getByRole("button", { name: /back to library/i }));
      expect(screen.getByRole("heading", { name: "Books" })).toBeVisible();
      fireEvent.click(await openDetails());
      await act(async () => {
        if (outcome === "success")
          pending.resolve({
            path: "/sentence-study",
            query: { book_id: "local-book" },
          });
        else pending.reject(new Error("Retired request"));
        await pending.promise.catch(() => undefined);
      });

      expect(screen.getByRole("heading", { name: "Local Book" })).toBeVisible();
      expect(routerMocks.navigate).not.toHaveBeenCalled();
      expect(
        screen.queryByText(/couldn't open this learning mode/i),
      ).not.toBeInTheDocument();
    },
  );

  it("reopens committed Books and trusted open targets with a new empty cache during an outage", async () => {
    const user = userEvent.setup();
    const view = render(
      <MemoryRouter>
        <SourceLibraryView />
      </MemoryRouter>,
    );
    await user.click(
      await screen.findByRole("button", { name: "Open Local Book details" }),
    );
    await user.click(screen.getByRole("button", { name: /^Reading/i }));
    await waitFor(() =>
      expect(routerMocks.navigate).toHaveBeenCalledWith(
        "/reading?book_id=local-book",
      ),
    );
    const prepared = await business.storage.query(
      cacheFixture.cache.getScope()!,
      { collection: "open-targets", parent: "11", limit: 10 },
    );
    expect(prepared.records).toHaveLength(1);
    expect(prepared.records[0].value).toMatchObject({
      canonical_source_id: "local-book",
      document_revision: "epub-v1",
    });
    view.unmount();
    removePreparation?.();
    cacheFixture.queries.dispose();
    cacheFixture.cache.dispose();
    cacheFixture.cache = new ClientReadCache(createMemoryCacheStorage());
    cacheFixture.cache.setScope(
      createCacheScope("https://library.test", "account-a"),
    );
    await business.reopen(cacheFixture.cache, false);
    cacheFixture.queries = createClientReadQueryClient(cacheFixture.cache);
    removePreparation = registerLibraryPreparation(
      business.runtime,
      cacheFixture.request,
    );
    cacheFixture.request.mockRejectedValue(new TypeError("offline"));
    sourcesApiMocks.openItem
      .mockClear()
      .mockRejectedValue(new TypeError("offline"));
    routerMocks.navigate.mockClear();
    render(
      <MemoryRouter>
        <SourceLibraryView />
      </MemoryRouter>,
    );
    await user.click(
      await screen.findByRole("button", { name: "Open Local Book details" }),
    );
    await user.click(screen.getByRole("button", { name: /^Reading/i }));
    await waitFor(() =>
      expect(routerMocks.navigate).toHaveBeenCalledWith(
        "/reading?book_id=local-book",
      ),
    );
    expect(sourcesApiMocks.openItem).not.toHaveBeenCalled();
    expect(
      (
        await business.storage.query(cacheFixture.cache.getScope()!, {
          collection: "open-targets",
          parent: "11",
          limit: 10,
        })
      ).records,
    ).toEqual(prepared.records);
  });

  it("filters local shelf items by library collection", async () => {
    const user = userEvent.setup();
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValueOnce({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          library_collections: [
            {
              collection_db_id: 91,
              collection_key: "manual:english",
              title: "英语",
              summary: "自建 / 英语",
              item_count: 1,
              origin: "manual",
              pinned_home: false,
              home_sort_order: null,
              match_rules: {
                folder_keys: ["自建/英语"],
                folder_prefixes: [],
              },
            },
            {
              collection_db_id: 92,
              collection_key: "manual:ui-ux",
              title: "UI UX",
              summary: "自建 / UI UX",
              item_count: 1,
              origin: "manual",
              pinned_home: false,
              home_sort_order: null,
              match_rules: {
                folder_keys: ["自建/UI UX"],
                folder_prefixes: [],
              },
            },
          ],
          items: [
            shelfBook(21, "english-book", "English Book", {
              library_folder: {
                root_kind: "folder",
                folder_key: "自建/英语",
                rel_path: "自建/英语/english-book.epub",
                parent_dirs: ["自建", "英语"],
              },
            }),
            shelfBook(22, "ux-book", "UX Book", {
              library_folder: {
                root_kind: "folder",
                folder_key: "自建/UI UX",
                rel_path: "自建/UI UX/ux-book.epub",
                parent_dirs: ["自建", "UI UX"],
              },
            }),
          ],
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText("English Book")).length).toBeGreaterThan(
      0,
    );
    expect(screen.getAllByText("UX Book").length).toBeGreaterThan(0);
    expect(
      screen.getByRole("group", { name: /library collections/i }),
    ).toBeVisible();

    await user.click(screen.getByRole("button", { name: "英语" }));

    expect(screen.getAllByText("English Book").length).toBeGreaterThan(0);
    expect(screen.queryByText("UX Book")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /all collections/i }));

    expect(screen.getAllByText("English Book").length).toBeGreaterThan(0);
    expect(screen.getAllByText("UX Book").length).toBeGreaterThan(0);
  });

  it("searches the full shelf and renders one stable result page", async () => {
    const user = userEvent.setup();
    const source = {
      source_id: "builtin:reading:local",
      source_type: "reading",
      title: "Local EPUB Library",
      summary: "Local books",
      item_count: 55,
    };
    const firstPage = [
      shelfBook(21, "the-long-way-home", "The Long Way Home"),
      shelfBook(22, "small-things", "Small Things Like These"),
      ...Array.from({ length: 48 }, (_, index) => ({
        item_db_id: 1000 + index,
        item_id: `other-${index}`,
        title: `Other volume ${index}`,
        item_type: "book",
        mode_capabilities: { reading: "native" },
      })),
    ];
    sourcesApiMocks.getLocalSourceLibrary.mockImplementation(
      async (request) => {
        if (!request.sourceId)
          return {
            sources: [{ ...source, items: firstPage, has_more_items: true }],
          };
        expect(request).toEqual({
          sourceId: source.source_id,
          collectionKey: null,
          itemsLimit: 49,
          itemsOffset: 49,
        });
        return {
          sources: [
            {
              ...source,
              has_more_items: false,
              items_offset: 49,
              items: [
                firstPage[49]!,
                ...Array.from({ length: 5 }, (_, index) => ({
                  item_db_id: 101 + index,
                  item_id: `course-101-volume-${index + 1}`,
                  title: `Course 101 Volume ${index + 1}`,
                  item_type: "book",
                  mode_capabilities: { reading: "native" },
                })),
              ],
            },
          ],
        };
      },
    );

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    const search = await screen.findByRole("searchbox", {
      name: "Search books",
    });
    expect(screen.getAllByText("The Long Way Home").length).toBeGreaterThan(0);
    expect(
      screen.getAllByText("Small Things Like These").length,
    ).toBeGreaterThan(0);

    const resource = libraryPageLocalResource(cacheFixture.request, {
      sourceId: "builtin:reading:local",
      locale: "en-US",
      limit: 100,
    });
    await act(async () => {
      while (
        !(await resource.read(await business.runtime.context())).complete
      ) {
        await business.runtime.synchronize(
          {
            ...resource,
            async synchronize(context) {
              await synchronizeLibraryPage(context, cacheFixture.request, {
                sourceId: "builtin:reading:local",
                locale: "en-US",
              });
            },
          },
          true,
        );
      }
    });
    expect(
      (await resource.read(await business.runtime.context())).data?.source
        ?.items,
    ).toHaveLength(55);
    business.runtime.setAvailable(false);
    const searchReads = vi.spyOn(business.storage, "libraryPageSnapshot");
    await user.type(search, "101");
    await waitFor(() =>
      expect(searchReads).toHaveBeenCalledWith(
        cacheFixture.cache.getScope(),
        expect.objectContaining({
          sourceId: source.source_id,
          search: "101",
        }),
        expect.anything(),
      ),
    );
    expect(
      await screen.findAllByRole("button", {
        name: /Open Course 101 Volume \d details/,
      }),
    ).toHaveLength(5);
    expect(screen.queryByText("The Long Way Home")).not.toBeInTheDocument();
    expect(sourcesApiMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(2);

    await user.click(
      screen.getByRole("button", { name: "Clear library search" }),
    );

    expect(screen.getAllByText("The Long Way Home").length).toBeGreaterThan(0);
    expect(
      screen.getAllByText("Small Things Like These").length,
    ).toBeGreaterThan(0);
    expect(screen.queryByText(/Course 101 Volume/)).not.toBeInTheDocument();
  });

  it("loads local shelf items in pages automatically", async () => {
    let triggerIntersection: () => void = () => {
      throw new Error("IntersectionObserver was not initialized");
    };
    const disconnect = vi.fn();
    vi.stubGlobal(
      "IntersectionObserver",
      vi.fn(function (callback: IntersectionObserverCallback) {
        triggerIntersection = () => {
          callback(
            [{ isIntersecting: true } as IntersectionObserverEntry],
            {} as IntersectionObserver,
          );
        };
        return {
          disconnect,
          observe: vi.fn(),
          takeRecords: vi.fn(() => []),
          unobserve: vi.fn(),
        };
      }),
    );
    sourcesApiMocks.getLocalSourceLibrary
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Local EPUB Library",
            summary: "Local books",
            item_count: 236,
            items_limit: 0,
            items_offset: 0,
            has_more_items: true,
            items: [],
          },
        ],
      })
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Local EPUB Library",
            summary: "Local books",
            item_count: 236,
            items_limit: 36,
            items_offset: 0,
            has_more_items: true,
            items: [
              shelfBook(21, "first-book", "First Book"),
              {
                item_db_id: 23,
                item_id: "pending-book",
                title: "Pending Book",
                item_type: "book",
                index_status: "discovered",
                mode_capabilities: { reading: "native" },
              },
            ],
          },
        ],
      })
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Local EPUB Library",
            summary: "Local books",
            item_count: 2,
            items_limit: 36,
            items_offset: 2,
            has_more_items: false,
            items: [shelfBook(22, "second-book", "Second Book")],
          },
        ],
      });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText("First Book")).length).toBeGreaterThan(
      0,
    );
    expect((await screen.findAllByText("Pending Book")).length).toBeGreaterThan(
      0,
    );
    expect(screen.getByText("236 items")).toBeInTheDocument();
    expect(sourcesApiMocks.getLocalSourceLibrary).toHaveBeenNthCalledWith(1, {
      itemsLimit: 0,
    });
    expect(sourcesApiMocks.getLocalSourceLibrary).toHaveBeenNthCalledWith(2, {
      collectionKey: null,
      itemsLimit: 49,
      itemsOffset: 0,
      sourceId: "builtin:reading:local",
    });

    triggerIntersection();

    await waitFor(() => {
      expect(screen.getAllByText("Second Book").length).toBeGreaterThan(0);
    });
    expect(
      (await screen.findAllByRole("heading", { level: 3 })).map(
        (heading) => heading.textContent,
      ),
    ).toEqual(["First Book", "Pending Book", "Second Book"]);
    expect(screen.getAllByText("First Book").length).toBeGreaterThan(0);
    expect(sourcesApiMocks.getLocalSourceLibrary).toHaveBeenNthCalledWith(3, {
      collectionKey: null,
      itemsLimit: 49,
      itemsOffset: 2,
      sourceId: "builtin:reading:local",
    });
    expect(
      screen.queryByRole("button", { name: "Load more" }),
    ).not.toBeInTheDocument();
  });

  it("keeps the all collections count when loading a collection page", async () => {
    const user = userEvent.setup();
    const collection = {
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
    };
    const directorySource = {
      source_id: "builtin:reading:local",
      source_type: "reading",
      title: "Local EPUB Library",
      summary: "Local books",
      item_count: 236,
      items_limit: 0,
      items_offset: 0,
      has_more_items: true,
      library_collections: [collection],
      items: [],
    };
    const generalBook = shelfBook(21, "general-book", "General Book");
    const englishBook = shelfBook(22, "english-book", "English Book", {
      library_folder: {
        root_kind: "folder",
        folder_key: "Local/English",
        rel_path: "Local/English/book.epub",
        parent_dirs: ["Local", "English"],
      },
    });
    // Preparation can reread the directory or page in either order. Never let
    // this scenario fall back to the unrelated one-book default fixture.
    sourcesApiMocks.getLocalSourceLibrary.mockImplementation(
      async ({ sourceId, collectionKey, itemsLimit = 0, itemsOffset = 0 }) => {
        if (!sourceId)
          return { schema_version: "1.0", sources: [directorySource] };
        expect(sourceId).toBe(directorySource.source_id);
        expect([null, collection.collection_key]).toContain(
          collectionKey ?? null,
        );
        const filtered = collectionKey === collection.collection_key;
        return {
          schema_version: "1.0",
          sources: [
            {
              ...directorySource,
              item_count: filtered ? 12 : 236,
              items_limit: itemsLimit,
              items_offset: itemsOffset,
              has_more_items: !filtered && itemsOffset === 0,
              items:
                itemsOffset === 0 ? [filtered ? englishBook : generalBook] : [],
            },
          ],
        };
      },
    );

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText("General Book")).length).toBeGreaterThan(
      0,
    );
    await user.click(screen.getByRole("button", { name: "English" }));

    await waitFor(() => {
      expect(screen.getAllByText("English Book").length).toBeGreaterThan(0);
    });

    expect(
      within(screen.getByRole("button", { name: "All collections" })).getByText(
        "236",
      ),
    ).toBeInTheDocument();
    expect(
      within(screen.getByRole("button", { name: "English" })).getByText("12"),
    ).toBeInTheDocument();
  });

  it("persists the selected library collection in the URL", async () => {
    const user = userEvent.setup();
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValueOnce(
      localReadingLibraryWithCollections(),
    );

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <LocationProbe />
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText("English Book")).length).toBeGreaterThan(
      0,
    );

    await user.click(screen.getByRole("button", { name: "英语" }));

    await waitFor(() => {
      expect(screen.getByTestId("current-location")).toHaveTextContent(
        "/library?collection=manual%3Aenglish",
      );
      expect(screen.getByTestId("current-location").textContent).not.toContain(
        "source_id=",
      );
    });
  });

  it("restores the selected library collection from the URL", async () => {
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValueOnce(
      localReadingLibraryWithCollections(),
    );

    render(
      <MemoryRouter initialEntries={["/library?collection=manual%3Aenglish"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText("English Book")).length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByText("UX Book")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "英语" })).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  it("filters AI library collections by stable item ids", async () => {
    const user = userEvent.setup();
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValueOnce({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          item_count: 2,
          library_collections: [
            {
              collection_db_id: 100,
              collection_key: "intent:technology",
              title: "Technology",
              summary: "Software and systems",
              item_count: 1,
              origin: "intent_llm",
              pinned_home: false,
              home_sort_order: null,
              match_rules: {
                folder_keys: [],
                folder_prefixes: [],
                item_ids: ["technology-book"],
              },
            },
          ],
          classification_status: {
            status: "completed",
            pending_item_count: 0,
          },
          items: [
            shelfBook(41, "technology-book", "Technology Book"),
            shelfBook(42, "general-book", "General Book"),
          ],
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect(
      (await screen.findAllByText("Technology Book")).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("General Book").length).toBeGreaterThan(0);
    expect(screen.queryByText("Library collections")).not.toBeInTheDocument();
    expect(
      screen.queryByText(
        "Describe how you want these books grouped, then review the result before applying it.",
      ),
    ).not.toBeInTheDocument();

    const collectionGroup = screen.getByRole("group", {
      name: "Library collections",
    });
    const collectionButtons = within(collectionGroup).getAllByRole("button");
    expect(collectionButtons).toHaveLength(3);
    expect(collectionButtons[0]).toHaveAccessibleName("All collections");
    expect(collectionButtons[1]).toHaveAccessibleName("Technology");
    expect(collectionButtons[2]).toHaveAccessibleName("Reorganize with AI");
    expect(collectionButtons[2]).not.toHaveTextContent(/\S/);
    expect(collectionButtons[0]).toHaveClass(
      "border",
      "border-action-primary-border",
    );
    expect(collectionButtons[1]).toHaveClass("border", "border-border-default");

    await user.click(screen.getByRole("button", { name: "Technology" }));

    expect(collectionButtons[1]).toHaveAttribute("aria-pressed", "true");
    expect(collectionButtons[1]).toHaveClass(
      "border",
      "border-action-primary-border",
    );
    expect(collectionButtons[0]).toHaveClass("border", "border-border-default");
    expect(screen.getAllByText("Technology Book").length).toBeGreaterThan(0);
    expect(screen.queryByText("General Book")).not.toBeInTheDocument();
  });

  it("filters local shelf items by generated library collections", async () => {
    const user = userEvent.setup();
    const seriesRoot =
      "AliYunPanDownload/文件/来自分享/Magic Tree House 神奇树屋01-55（MOBI+PDF+MP3）";
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValueOnce({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          library_collections: [
            {
              collection_db_id: 101,
              collection_key: "auto:mth",
              title: "Magic Tree House 神奇树屋01-55（MOBI+PDF+MP3）",
              summary: seriesRoot.replaceAll("/", " / "),
              item_count: 2,
              origin: "fallback",
              pinned_home: false,
              home_sort_order: null,
              match_rules: {
                folder_keys: [],
                folder_prefixes: [seriesRoot],
              },
            },
          ],
          items: [
            shelfBook(51, "mth-01", "01 Dinosaurs Before Dark", {
              library_folder: {
                root_kind: "folder",
                folder_key: `${seriesRoot}/01 Dinosaurs Before Dark`,
                rel_path: `${seriesRoot}/01 Dinosaurs Before Dark/book.epub`,
                parent_dirs: [
                  ...seriesRoot.split("/"),
                  "01 Dinosaurs Before Dark",
                ],
              },
            }),
            shelfBook(52, "mth-02", "02 The Knight at Dawn", {
              library_folder: {
                root_kind: "folder",
                folder_key: `${seriesRoot}/02 The Knight at Dawn`,
                rel_path: `${seriesRoot}/02 The Knight at Dawn/book.epub`,
                parent_dirs: [
                  ...seriesRoot.split("/"),
                  "02 The Knight at Dawn",
                ],
              },
            }),
            shelfBook(53, "standalone", "Standalone Book", {
              library_folder: {
                root_kind: "folder",
                folder_key: "自建/英语",
                rel_path: "自建/英语/standalone.epub",
                parent_dirs: ["自建", "英语"],
              },
            }),
          ],
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect(
      (await screen.findAllByText("01 Dinosaurs Before Dark")).length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("02 The Knight at Dawn").length).toBeGreaterThan(
      0,
    );
    expect(screen.getAllByText("Standalone Book").length).toBeGreaterThan(0);
    expect(
      screen.getByRole("group", { name: /library collections/i }),
    ).toBeVisible();
    expect(
      screen.getByRole("button", {
        name: "Magic Tree House 神奇树屋01-55（MOBI+PDF+MP3）",
      }),
    ).toBeVisible();
    expect(
      screen.queryByRole("button", {
        name: `${seriesRoot.replaceAll("/", " / ")} / 01 Dinosaurs Before Dark`,
      }),
    ).not.toBeInTheDocument();

    await user.click(
      screen.getByRole("button", {
        name: "Magic Tree House 神奇树屋01-55（MOBI+PDF+MP3）",
      }),
    );

    expect(
      screen.getAllByText("01 Dinosaurs Before Dark").length,
    ).toBeGreaterThan(0);
    expect(screen.getAllByText("02 The Knight at Dawn").length).toBeGreaterThan(
      0,
    );
    expect(screen.queryByText("Standalone Book")).not.toBeInTheDocument();
  });

  it("refreshes only the mounted source shelf after an upload batch completes", async () => {
    vi.spyOn(authService, "getSessionScope").mockReturnValue(
      createCacheScope("https://library.test", "account-a"),
    );
    const invalidateScope = vi.spyOn(cacheFixture.cache, "invalidateScope");
    sourcesApiMocks.getLocalSourceLibrary
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Local EPUB Library",
            summary: "Local books",
            items: [shelfBook(31, "old-book", "Old Book")],
          },
        ],
      })
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Local EPUB Library",
            summary: "Local books",
            items: [
              shelfBook(31, "old-book", "Old Book"),
              shelfBook(32, "uploaded-book", "Uploaded Book"),
            ],
          },
        ],
      });
    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    await waitFor(() =>
      expect(screen.getAllByText("Old Book").length).toBeGreaterThan(0),
    );

    act(() => {
      notifyContentUploadBatchCompleted(
        createCacheScope("https://library.test", "account-a"),
      );
    });

    await waitFor(() =>
      expect(sourcesApiMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(2),
    );
    expect(screen.getAllByText("Uploaded Book").length).toBeGreaterThan(0);
    expect(sourcesApiMocks.refreshContentIndex).not.toHaveBeenCalled();
    expect(invalidateScope).not.toHaveBeenCalled();
  });

  it("refreshes shelf data without starting indexing or waiting for index status", async () => {
    vi.useFakeTimers();
    sourcesApiMocks.getLocalSourceLibrary
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Local EPUB Library",
            summary: "Local books",
            items: [shelfBook(31, "old-book", "Old Book")],
          },
        ],
      })
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Local EPUB Library",
            summary: "Local books",
            items: [
              shelfBook(31, "old-book", "Old Book"),
              shelfBook(32, "fresh-book", "Fresh Book"),
            ],
          },
        ],
      });
    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    await vi.waitFor(() =>
      expect(screen.getAllByText("Old Book").length).toBeGreaterThan(0),
    );

    fireEvent.click(screen.getByRole("button", { name: /refresh shelf/i }));

    await vi.waitFor(() =>
      expect(screen.getAllByText("Fresh Book").length).toBeGreaterThan(0),
    );
    expect(sourcesApiMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(2);
    expect(sourcesApiMocks.refreshContentIndex).not.toHaveBeenCalled();
    expect(sourcesApiMocks.getContentIndexStatus).not.toHaveBeenCalled();
    expect(
      screen.queryByRole("button", { name: "Indexing shelf" }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /refresh shelf/i }),
    ).toBeEnabled();
  });

  it("reloads shelf data while background reading indexing is running", async () => {
    vi.useFakeTimers();
    sourcesApiMocks.getLocalSourceLibrary
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Local EPUB Library",
            summary: "Local books",
            items: [shelfBook(45, "watch-book", "Watch Book")],
          },
        ],
      })
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Local EPUB Library",
            summary: "Local books",
            items: [
              shelfBook(45, "watch-book", "Watch Book", {
                index_status: "indexing",
              }),
            ],
          },
        ],
      });
    sourcesApiMocks.getContentIndexStatus.mockResolvedValueOnce(
      indexStatus({
        status: "running",

        generation: 7,
        started_at: "2026-06-16T12:00:00+00:00",

        stats: {},
      }),
    );

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    await vi.waitFor(() =>
      expect(screen.getAllByText("Watch Book").length).toBeGreaterThan(0),
    );

    await vi.advanceTimersByTimeAsync(3000);

    expect(sourcesApiMocks.getContentIndexStatus).toHaveBeenCalledTimes(1);
    await vi.waitFor(() =>
      expect(sourcesApiMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(2),
    );
    await vi.waitFor(() =>
      expect(screen.getByLabelText("Index status: Indexing")).toBeVisible(),
    );
  });

  it("updates button indexing progress without reloading the whole shelf", async () => {
    vi.useFakeTimers();
    sourcesApiMocks.getContentIndexStatus.mockResolvedValue(
      indexStatus({
        status: "running",

        generation: 8,
        started_at: "2026-06-16T12:00:00+00:00",

        stats: {
          phase: "building_units",
          processed_items: 12,
          total_items: 46,
          current_item: { title: "Progress Book" },
        },
      }),
    );
    sourcesApiMocks.getLocalSourceLibrary
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Local EPUB Library",
            summary: "Local books",
            items: [
              shelfBook(46, "progress-book", "Progress Book", {
                index_status: "indexing",
              }),
            ],
          },
        ],
      })
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Local EPUB Library",
            summary: "Local books",
            items: [
              shelfBook(46, "progress-book", "Progress Book", {
                index_status: "indexing",
                indexed_units: 12,
              }),
            ],
          },
        ],
      });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    await vi.waitFor(() =>
      expect(screen.getAllByText("Progress Book").length).toBeGreaterThan(0),
    );
    expect(screen.queryByText("12 units")).not.toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(2500);

    await vi.waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Indexing 12/46 · Progress Book" }),
      ).toBeVisible(),
    );
    expect(screen.queryByText("12 units")).not.toBeInTheDocument();
    expect(sourcesApiMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(1);
  });

  it("keeps the refresh button in indexing state while shelf items are pending", async () => {
    vi.useFakeTimers();
    sourcesApiMocks.getContentIndexStatus.mockResolvedValue(
      indexStatus({
        status: "idle",

        generation: 8,
        started_at: null,

        stats: {},
      }),
    );
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValue({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          items: [
            shelfBook(47, "pending-book", "Pending Book", {
              index_status: "indexing",
            }),
          ],
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    await vi.waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Open Pending Book details" }),
      ).toBeVisible(),
    );
    const button = screen.getByRole("button", { name: "Indexing shelf" });
    const spinner = screen.getByTestId("shelf-refresh-spinner");

    expect(button).toHaveTextContent("Indexing shelf");
    expect(spinner).toHaveClass("animate-spin");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(2500);

    await vi.waitFor(() =>
      expect(sourcesApiMocks.getContentIndexStatus).toHaveBeenCalledTimes(1),
    );
    expect(screen.getByRole("button", { name: "Indexing shelf" })).toBe(button);
    expect(screen.getByTestId("shelf-refresh-spinner")).toBe(spinner);
  });

  it("does not reload the whole shelf on repeated running status polling", async () => {
    vi.useFakeTimers();
    sourcesApiMocks.getContentIndexStatus.mockResolvedValue(
      indexStatus({
        status: "running",

        generation: 8,
        started_at: "2026-06-16T12:00:00+00:00",

        stats: {},
      }),
    );
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValue({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          items: [
            shelfBook(47, "steady-indexing-book", "Steady Indexing Book", {
              index_status: "indexing",
            }),
          ],
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    await vi.waitFor(() =>
      expect(
        screen.getAllByText("Steady Indexing Book").length,
      ).toBeGreaterThan(0),
    );
    expect(sourcesApiMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2500);
    await vi.waitFor(() =>
      expect(sourcesApiMocks.getContentIndexStatus).toHaveBeenCalledTimes(1),
    );
    expect(sourcesApiMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(2000);
    await vi.waitFor(() =>
      expect(sourcesApiMocks.getContentIndexStatus).toHaveBeenCalledTimes(2),
    );
    expect(sourcesApiMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(1);
  });

  it("shows backend indexing progress from status polling", async () => {
    vi.useFakeTimers();
    sourcesApiMocks.getContentIndexStatus.mockResolvedValue(
      indexStatus({
        status: "running",

        generation: 9,
        started_at: "2026-06-16T12:00:00+00:00",

        stats: {
          phase: "building_units",
          processed_items: 2,
          total_items: 46,
          current_item: { title: "Big EPUB" },
        },
      }),
    );
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValue({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          items: [
            shelfBook(47, "big-epub", "Big EPUB", {
              index_status: "indexing",
            }),
          ],
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    await vi.waitFor(() =>
      expect(screen.getAllByText("Big EPUB").length).toBeGreaterThan(0),
    );
    expect(screen.queryByText(/Indexing 2\/46/)).not.toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(2500);

    await vi.waitFor(() =>
      expect(
        screen.getByRole("button", { name: "Indexing 2/46 · Big EPUB" }),
      ).toBeVisible(),
    );
    expect(
      screen.getByRole("button", { name: "Indexing 2/46 · Big EPUB" }),
    ).toHaveTextContent("Indexing 2/46");
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("detects backend periodic indexing after the page first sees idle status", async () => {
    vi.useFakeTimers();
    sourcesApiMocks.getContentIndexStatus
      .mockResolvedValueOnce(
        indexStatus({
          status: "idle",

          generation: 9,
          started_at: null,

          stats: {},
        }),
      )
      .mockResolvedValueOnce(
        indexStatus({
          status: "running",

          generation: 10,
          started_at: "2026-06-16T12:05:00+00:00",

          stats: {
            phase: "building_units",
            processed_items: 0,
            total_items: 3,
            current_item: { title: "Periodic Book" },
          },
        }),
      );
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValue({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          items: [shelfBook(48, "periodic-book", "Periodic Book")],
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    await vi.waitFor(() =>
      expect(screen.getAllByText("Periodic Book").length).toBeGreaterThan(0),
    );

    await vi.advanceTimersByTimeAsync(2500);

    expect(sourcesApiMocks.getContentIndexStatus).toHaveBeenCalledTimes(1);
    expect(
      screen.queryByText("Indexing 0/3 · Periodic Book"),
    ).not.toBeInTheDocument();

    await vi.advanceTimersByTimeAsync(10000);

    await vi.waitFor(() =>
      expect(screen.getByText("Indexing 0/3 · Periodic Book")).toBeVisible(),
    );
  });

  it("reloads shelf data when idle status reports a new generation", async () => {
    vi.useFakeTimers();
    sourcesApiMocks.getContentIndexStatus
      .mockResolvedValueOnce(
        indexStatus({
          status: "idle",

          generation: 9,
          started_at: null,

          stats: {},
        }),
      )
      .mockResolvedValueOnce(
        indexStatus({
          status: "idle",

          generation: 10,
          started_at: "2026-06-16T12:05:00+00:00",
          completed_at: "2026-06-16T12:05:02+00:00",

          stats: { phase: "complete" },
        }),
      );
    sourcesApiMocks.getLocalSourceLibrary
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Local EPUB Library",
            summary: "Local books",
            items: [shelfBook(49, "old-book", "Old Book")],
          },
        ],
      })
      .mockResolvedValueOnce({
        schema_version: "1.0",
        sources: [
          {
            source_id: "builtin:reading:local",
            source_type: "reading",
            title: "Local EPUB Library",
            summary: "Local books",
            items: [shelfBook(50, "new-book", "New Book")],
          },
        ],
      });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    await vi.waitFor(() =>
      expect(screen.getAllByText("Old Book").length).toBeGreaterThan(0),
    );

    await vi.advanceTimersByTimeAsync(2500);
    expect(sourcesApiMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10000);

    await vi.waitFor(() =>
      expect(sourcesApiMocks.getLocalSourceLibrary).toHaveBeenCalledTimes(2),
    );
    await vi.waitFor(() =>
      expect(screen.getAllByText("New Book").length).toBeGreaterThan(0),
    );
  });

  it("shows per-book indexing status and disables study actions while indexing", async () => {
    const user = userEvent.setup();
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValueOnce({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          items: [
            {
              item_db_id: 51,
              item_id: "indexing-book",
              title: "Indexing Book",
              item_type: "book",
              mode_capabilities: {
                reading: "native",
                sentence_study: "native",
              },
              index_status: "indexing",
            },
            {
              item_db_id: 52,
              item_id: "queued-book",
              title: "Queued Book",
              item_type: "book",
              mode_capabilities: {
                reading: "native",
                sentence_study: "native",
              },
              index_status: "queued",
            },
          ],
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect(
      (await screen.findAllByText("Indexing Book")).length,
    ).toBeGreaterThan(0);
    expect(screen.getByText("Indexing")).toBeVisible();
    expect(
      within(
        await screen.findByRole("button", { name: "Open Queued Book details" }),
      ).getByLabelText("Index status: Queued"),
    ).toBeVisible();

    await user.click(
      await screen.findByRole("button", { name: "Open Indexing Book details" }),
    );

    expect(
      screen.getByText(
        "Generating reading units. This book will be available when indexing finishes.",
      ),
    ).toBeVisible();
    const readingButton = screen.getByRole("button", { name: /Reading/i });
    const sentenceStudyButton = screen.getByRole("button", {
      name: /Sentence Study/i,
    });
    expect(readingButton).toBeDisabled();
    expect(sentenceStudyButton).toBeDisabled();

    await user.click(sentenceStudyButton);
    expect(sourcesApiMocks.openItem).not.toHaveBeenCalled();
  });

  it("blocks migration-pending books without losing their learning-data context", async () => {
    const user = userEvent.setup();
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValueOnce({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          items: [
            {
              item_db_id: 60,
              item_id: "migration-book",
              title: "Migration Book",
              item_type: "book",
              mode_capabilities: {
                reading: "native",
                sentence_study: "native",
              },
              index_status: "migration_blocked",
              index_error: "EPUB reference migration cannot commit",
            },
          ],
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect(
      (await screen.findAllByText("Migration Book")).length,
    ).toBeGreaterThan(0);
    expect(
      screen.getByLabelText("Index status: Learning migration"),
    ).toBeVisible();

    await user.click(
      await screen.findByRole("button", {
        name: "Open Migration Book details",
      }),
    );

    expect(screen.getByText("Learning migration")).toBeVisible();
    expect(
      screen.getByText(
        "Saved reading and review positions are being migrated. Your learning data is preserved; try this book again after indexing finishes.",
      ),
    ).toBeVisible();
    const readingButton = screen.getByRole("button", { name: /Reading/i });
    const sentenceStudyButton = screen.getByRole("button", {
      name: /Sentence Study/i,
    });
    expect(readingButton).toBeDisabled();
    expect(sentenceStudyButton).toBeDisabled();

    await user.click(readingButton);
    expect(sourcesApiMocks.openItem).not.toHaveBeenCalled();
  });

  it("uses Reading Resources failure wording and light badge text for index states", async () => {
    const user = userEvent.setup();
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValueOnce({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          items: [
            {
              item_db_id: 61,
              item_id: "drm-book",
              title: "DRM Book",
              item_type: "book",
              summary:
                "Local AZW3 resource. Conversion to EPUB is required before reading.",
              mode_capabilities: {
                reading: "native",
                sentence_study: "native",
              },
              index_status: "failed",
              index_error: "ebook-convert failed: DRMError",
              source_format: "azw3",
            },
            shelfBook(62, "indexing-book", "Indexing Book", {
              index_status: "indexing",
            }),
            shelfBook(63, "large-book", "Large Book", {
              index_status: "too_many_units",
            }),
          ],
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText("DRM Book")).length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Index status: DRM blocked")).toBeVisible();
    expect(
      screen.queryByLabelText("Index status: Index failed"),
    ).not.toBeInTheDocument();
    const indexingBadge = screen.getByLabelText("Index status: Indexing");
    expect(indexingBadge).toHaveClass("text-text-inverse");
    expect(indexingBadge).toHaveClass("py-1");
    expect(
      indexingBadge.querySelector('[aria-hidden="true"]'),
    ).not.toBeInTheDocument();
    expect(screen.getByLabelText("Index status: Too large")).toHaveClass(
      "text-text-inverse",
    );

    await user.click(
      await screen.findByRole("button", { name: "Open DRM Book details" }),
    );

    expect(screen.getByText("DRM blocked")).toBeVisible();
    expect(
      screen.getByText(
        "This file is protected by DRM. Import a DRM-free EPUB instead.",
      ),
    ).toBeVisible();
    const readingButton = screen.getByRole("button", { name: /Reading/i });
    const sentenceStudyButton = screen.getByRole("button", {
      name: /Sentence Study/i,
    });
    expect(readingButton).toBeDisabled();
    expect(sentenceStudyButton).toBeDisabled();

    await user.click(readingButton);
    expect(sourcesApiMocks.openItem).not.toHaveBeenCalled();
  });

  it("labels unsupported local reading formats instead of generic not ready", async () => {
    const user = userEvent.setup();
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValueOnce({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          items: [
            {
              item_db_id: 71,
              item_id: "pdf-book",
              title: "PDF Book",
              item_type: "book",
              mode_capabilities: {
                reading: "unsupported",
                sentence_study: "unsupported",
              },
              index_status: "pending_materialization",
              source_format: "pdf",
            },
          ],
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText("PDF Book")).length).toBeGreaterThan(0);
    expect(screen.getByLabelText("Index status: Unsupported")).toBeVisible();
    expect(screen.queryByText("Not ready")).not.toBeInTheDocument();

    await user.click(
      await screen.findByRole("button", { name: "Open PDF Book details" }),
    );

    expect(screen.getByText("Unsupported")).toBeVisible();
    expect(screen.getByText("PDF reading is not supported yet.")).toBeVisible();
    expect(screen.getByText("No available mode.")).toBeVisible();
  });

  it("opens indexed PDF reading items without exposing Sentence Study", async () => {
    const user = userEvent.setup();
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValueOnce({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          items: [
            {
              item_db_id: 72,
              item_id: "pdf-book",
              title: "PDF Book",
              item_type: "book",
              mode_capabilities: {
                reading: "native",
                sentence_study: "unsupported",
              },
              index_status: "indexed",
              source_format: "pdf",
            },
          ],
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect((await screen.findAllByText("PDF Book")).length).toBeGreaterThan(0);
    expect(
      screen.queryByText("PDF reading is not supported yet."),
    ).not.toBeInTheDocument();

    await user.click(
      await screen.findByRole("button", { name: "Open PDF Book details" }),
    );

    expect(screen.getByRole("button", { name: /^Reading/i })).toBeEnabled();
    expect(
      screen.queryByRole("button", { name: /Sentence Study/i }),
    ).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: /^Reading/i }));

    expect(sourcesApiMocks.openItem).not.toHaveBeenCalled();
    expect(routerMocks.navigate).toHaveBeenCalledWith("/pdf/pdf-book");
  });

  it("preserves backend shelf order for local books", async () => {
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValueOnce({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          items: [
            {
              item_db_id: 81,
              item_id: "pdf-book",
              title: "PDF Book",
              item_type: "book",
              mode_capabilities: {
                reading: "unsupported",
                sentence_study: "unsupported",
              },
              index_status: "pending_materialization",
              source_format: "pdf",
            },
            {
              item_db_id: 82,
              item_id: "ready-book",
              title: "Ready Book",
              item_type: "book",
              mode_capabilities: {
                reading: "native",
                sentence_study: "native",
              },
              index_status: "indexed",
            },
            {
              item_db_id: 83,
              item_id: "drm-book",
              title: "DRM Book",
              item_type: "book",
              mode_capabilities: {
                reading: "native",
                sentence_study: "native",
              },
              index_status: "failed",
              index_error: "ebook-convert failed: DRMError",
              source_format: "azw3",
            },
          ],
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    await vi.waitFor(() =>
      expect(
        screen.getAllByRole("button", { name: /^Open .* details$/ }),
      ).toHaveLength(3),
    );
    const shelfButtons = screen
      .getAllByRole("button")
      .map((button) => button.getAttribute("aria-label") ?? "")
      .filter((label) => label.startsWith("Open "));

    expect(shelfButtons).toEqual([
      "Open PDF Book details",
      "Open Ready Book details",
      "Open DRM Book details",
    ]);
  });

  it.each([false, true])(
    "offers the reading picker from a confirmed empty directory before cards arrive (source retained: %s)",
    async (hasSource) => {
      const library = {
        schema_version: "1.0",
        sources: hasSource
          ? [
              {
                source_id: "builtin:reading:local",
                source_type: "reading",
                title: "Local EPUB Library",
                summary: "Local books",
                item_count: 0,
                items: [],
              },
            ]
          : [],
      };
      const page = Promise.withResolvers<typeof library>();
      sourcesApiMocks.getLocalSourceLibrary.mockImplementation(
        async ({ itemsLimit }) => (itemsLimit === 0 ? library : page.promise),
      );

      try {
        render(
          <MemoryRouter initialEntries={["/library"]}>
            <SourceLibraryView />
          </MemoryRouter>,
        );

        expect(
          await screen.findByRole("heading", { name: "No books yet" }),
        ).toBeVisible();
        expect(
          screen.getByText("Supported files: EPUB, PDF, MOBI, AZW, and AZW3"),
        ).toBeVisible();
        const shelf = within(screen.getByRole("main"));
        const addBook = shelf.getByRole("button", { name: "Add a book" });
        expect(shelf.getAllByRole("button")).toEqual([addBook]);
        expect(shelf.queryByRole("searchbox")).toBeNull();
        await userEvent.setup().click(addBook);
        expect(
          contentUploadMocks.openFilePicker,
        ).toHaveBeenCalledExactlyOnceWith("reading");
      } finally {
        await act(async () => page.resolve(library));
      }
    },
  );

  it("allows Reading but keeps Sentence Study disabled for too-large books", async () => {
    const user = userEvent.setup();
    sourcesApiMocks.getLocalSourceLibrary.mockResolvedValueOnce({
      schema_version: "1.0",
      sources: [
        {
          source_id: "builtin:reading:local",
          source_type: "reading",
          title: "Local EPUB Library",
          summary: "Local books",
          items: [
            {
              item_db_id: 91,
              item_id: "large-book",
              title: "Large Book",
              item_type: "book",
              mode_capabilities: {
                reading: "native",
                sentence_study: "native",
              },
              index_status: "too_many_units",
              index_error: "1822 units exceeds limit 1000",
              indexed_units: 1822,
            },
          ],
        },
      ],
    });

    render(
      <MemoryRouter initialEntries={["/library"]}>
        <SourceLibraryView />
      </MemoryRouter>,
    );

    expect(
      await screen.findByLabelText("Index status: Too large"),
    ).toBeVisible();

    await user.click(
      await screen.findByRole("button", { name: "Open Large Book details" }),
    );

    expect(screen.getByText("Too large")).toBeVisible();
    expect(
      screen.getByText(
        "Reading is available, but Sentence Study indexing was skipped because this book generated too many reading units. Split it into smaller EPUBs or raise the indexing limit to study it by sentence.",
      ),
    ).toBeVisible();
    const readingButton = screen.getByRole("button", { name: /Reading/i });
    const sentenceStudyButton = screen.getByRole("button", {
      name: /Sentence Study/i,
    });
    expect(readingButton).toBeEnabled();
    expect(sentenceStudyButton).toBeDisabled();

    await user.click(readingButton);
    expect(sourcesApiMocks.openItem).toHaveBeenCalledWith(91, "reading");
  });
});
