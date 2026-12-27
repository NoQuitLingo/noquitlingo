import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  createClientReadQueryClient,
  useNavigationReadModel,
} from "@noquitlingo/shared";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@noquitlingo/shared/client-cache";
import { authFetch } from "../../api/auth";
import { useDesktopNavigationSummary } from "./useDesktopNavigationSummary";
import { emptySourceSummary } from "../../api/navDashboard";
import {
  createWebLocalFixture,
  businessJson,
  type WebLocalFixture,
} from "../../test/localDataFixture";
let business: WebLocalFixture;

const fixture = vi.hoisted(() => ({
  cache: null as unknown as ClientReadCache,
  queries: null as unknown as ReturnType<typeof createClientReadQueryClient>,
  request: vi.fn(),
  catalog: vi.fn(),
  shares: vi.fn(),
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebClientCache: () => fixture.cache,
  getWebClientReadQueryClient: () => fixture.queries.client,
}));
vi.mock("../../api/auth", async (original) => ({
  ...(await original<typeof import("../../api/auth")>()),
  authFetch: fixture.request,
}));
vi.mock("../../utils/desktopBridge", () => ({ isDesktopRuntime: () => true }));
vi.mock("../../api/audiobookLocalContent", () => ({
  desktopLocalAudiobookSharesActiveBackend: fixture.shares,
}));
vi.mock("../../api/audiobook", async (original) => ({
  ...(await original<typeof import("../../api/audiobook")>()),
  listDesktopLocalAudiobooks: fixture.catalog,
}));
const local = () => ({
  sharesActiveBackend: false,
  items: [
    {
      id: "local",
      title: "Device book",
      catalog_key: "local:local",
      origin: "local",
      availability: ["local"],
    },
  ],
});
const remote = () => ({
  ...emptySourceSummary(),
  collections: {
    ...emptySourceSummary().collections,
    reading: {
      count: 1,
      previews: [
        {
          id: "book",
          item_id: "book",
          source_type: "epub",
          title: "Backend book",
        },
      ],
    },
  },
});
function View() {
  const navigation = useNavigationReadModel({
    cache: fixture.cache,
    request: authFetch,
    locale: "en-US",
    queryClient: fixture.queries.client,
  });
  const desktop = useDesktopNavigationSummary(navigation.data.summary, "en-US");
  return (
    <>
      <button onClick={() => void navigation.actions.refreshSummary()}>
        Refresh
      </button>
      <button onClick={() => void navigation.actions.revalidate()}>
        Focus
      </button>
      {Object.values(desktop.value?.collections ?? {}).flatMap((section) =>
        section.previews.map((item) => (
          <p key={item.id} data-cover={item.cover_url}>
            {item.title}
          </p>
        )),
      )}
    </>
  );
}
beforeEach(async () => {
  vi.clearAllMocks();
  fixture.cache = new ClientReadCache(createMemoryCacheStorage());
  fixture.cache.setScope(createCacheScope("https://desktop.test", "a"));
  business = await createWebLocalFixture(fixture.cache);
  fixture.queries = createClientReadQueryClient(fixture.cache);
  fixture.shares.mockResolvedValue(false);
  fixture.catalog.mockResolvedValue(local());
  fixture.request.mockImplementation(async (path: string) =>
    businessJson(path.includes("/continue?") ? { items: [] } : remote()),
  );
});
afterEach(() => {
  cleanup();
  fixture.queries.dispose();
  business.dispose();
  fixture.cache.dispose();
});

it("publishes backend metadata while the independent device catalog is unresolved", async () => {
  let finish!: (data: ReturnType<typeof local>) => void;
  fixture.catalog.mockReturnValue(
    new Promise((done) => {
      finish = done;
    }),
  );
  render(<View />);
  await screen.findByText("Backend book");
  expect(screen.queryByText("Device book")).toBeNull();
  await act(async () => finish(local()));
  await screen.findByText("Device book");
  expect(screen.getByText("Backend book")).toBeVisible();
});

it("fills only missing remote artwork from one admitted catalog page even without a device catalog", async () => {
  fixture.catalog.mockResolvedValue(null);
  const summary = emptySourceSummary();
  summary.collections.audiobook = {
    count: 3,
    previews: ["a", "b", "c"].map((id) => ({
      id: `audiobook:${id}`,
      item_id: id,
      title: `Book ${id}`,
      source_type: "audiobook" as const,
      cover_url: id === "b" ? "/existing.webp" : null,
    })),
  };
  fixture.request.mockImplementation(async (path: string) => {
    if (path.includes("/continue?")) return businessJson({ items: [] });
    if (!path.includes("/audiobook/library?")) return businessJson(summary);
    return Response.json(
      {
        items: ["b", "a"].map((id) => ({
          id,
          title: `Book ${id}`,
          source_kind: "managed",
          managed: true,
          cover_image_url: `/api/content/audiobook/${id}/cover?v=published`,
          track_count: 1,
          has_subtitles: false,
          transcript_status: "none",
          subscribed: false,
        })),
        total: 20,
        limit: 12,
        offset: 0,
      },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  });
  render(<View />);
  await waitFor(() =>
    expect(screen.getByText("Book a")).toHaveAttribute(
      "data-cover",
      "/api/content/audiobook/a/cover?v=published",
    ),
  );
  expect(screen.getByText("Book b")).toHaveAttribute(
    "data-cover",
    "/existing.webp",
  );
  expect(screen.getByText("Book c")).not.toHaveAttribute("data-cover");
  expect(
    fixture.request.mock.calls.filter(([path]) =>
      path.includes("/audiobook/library?"),
    ),
  ).toHaveLength(1);
});

it("keeps a device-only fallback on temporary remote failure but never revives a denied summary", async () => {
  fixture.request.mockRejectedValue(new TypeError("offline"));
  const view = render(<View />);
  await screen.findByText("Device book");
  fixture.request.mockImplementation(async () =>
    Response.json({}, { status: 403 }),
  );
  fireEvent.click(screen.getByText("Refresh"));
  await waitFor(() => expect(screen.queryByText("Device book")).toBeNull());
  const summaryReads = () =>
    fixture.request.mock.calls.filter(([path]) =>
      path.includes("/source-summary?"),
    ).length;
  const count = summaryReads();
  fireEvent.click(screen.getByText("Focus"));
  await act(async () => {});
  expect(summaryReads()).toBe(count);
  view.unmount();
  fixture.queries.dispose();
  fixture.cache.dispose();
  fixture.cache = new ClientReadCache(createMemoryCacheStorage());
  fixture.cache.setScope(createCacheScope("https://desktop.test", "a"));
  await business.reopen(fixture.cache, false);
  fixture.queries = createClientReadQueryClient(fixture.cache);
  fixture.catalog.mockClear();
  fixture.request.mockClear().mockRejectedValue(new TypeError("offline"));
  render(<View />);
  await waitFor(async () => {
    const snapshots = await business.storage.query(fixture.cache.getScope()!, {
      collection: "resource-snapshots",
      limit: 100,
    });
    expect(
      snapshots.records.some((record) => record.id.endsWith(":admission")),
    ).toBe(true);
  });
  expect(screen.queryByText("Device book")).toBeNull();
  expect(fixture.catalog).not.toHaveBeenCalled();
});

it("does not reuse an old device result after A-to-B-to-A", async () => {
  let finish!: (data: ReturnType<typeof local>) => void;
  fixture.catalog
    .mockReturnValueOnce(
      new Promise((done) => {
        finish = done;
      }),
    )
    .mockReturnValue(new Promise(() => undefined));
  render(<View />);
  await screen.findByText("Backend book");
  await waitFor(() => expect(fixture.catalog).toHaveBeenCalledOnce());
  await act(async () => {
    fixture.cache.setScope(createCacheScope("https://desktop.test", "b"));
    fixture.cache.setScope(createCacheScope("https://desktop.test", "a"));
  });
  await act(async () => finish(local()));
  await screen.findByText("Backend book");
  expect(screen.queryByText("Device book")).toBeNull();
});

it("skips scanning a shared media plane and its unnecessary full-summary request", async () => {
  fixture.shares.mockResolvedValue(true);
  render(<View />);
  await screen.findByText("Backend book");
  expect(fixture.catalog).not.toHaveBeenCalled();
  expect(
    fixture.request.mock.calls.some(([path]) =>
      path.includes("preview_limit=5000"),
    ),
  ).toBe(false);
});

it("deduplicates mirrors outside the lightweight Home preview without persisting the device merge", async () => {
  fixture.catalog.mockResolvedValue({
    sharesActiveBackend: false,
    items: [
      {
        ...local().items[0],
        id: "mirror",
        title: "Device mirror",
        canonical_id: "urn:mirror",
        track_count: 1,
      },
    ],
  });
  fixture.request.mockImplementation(async (path: string) => {
    if (path.includes("/continue?")) return businessJson({ items: [] });
    const summary = emptySourceSummary();
    summary.collections.audiobook = {
      count: 2,
      previews: [
        {
          id: "remote",
          item_id: "remote",
          source_type: "audiobook",
          title: "Remote only",
        },
        ...(path.includes("5000")
          ? [
              {
                id: "mirror",
                item_id: "mirror",
                source_type: "audiobook" as const,
                title: "Remote mirror",
                canonical_id: "urn:mirror",
                track_count: 1,
              },
            ]
          : []),
      ],
    };
    return businessJson(summary);
  });
  render(<View />);
  await screen.findByText("Device mirror");
  await screen.findByText("Remote only");
  await waitFor(() =>
    expect(
      fixture.request.mock.calls.some(([path]) => path.includes("5000")),
    ).toBe(true),
  );
  expect(screen.queryByText("Remote mirror")).toBeNull();
  const backendSnapshots = fixture.queries.client
    .getQueryCache()
    .getAll()
    .filter((query) => query.queryKey[0] === "local-data")
    .map((query) => query.state.data);
  expect(JSON.stringify(backendSnapshots)).not.toContain("Device mirror");
  const persisted = await business.storage.query(fixture.cache.getScope()!, {
    collection: "resource-snapshots",
    limit: 100,
  });
  expect(persisted.records.length).toBeGreaterThan(0);
  expect(JSON.stringify(persisted.records)).not.toContain("Device mirror");
});
