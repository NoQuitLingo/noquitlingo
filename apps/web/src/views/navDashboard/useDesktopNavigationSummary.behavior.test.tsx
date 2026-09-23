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
} from "@lumoralingo/shared";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { authFetch } from "../../api/auth";
import { useDesktopNavigationSummary } from "./useDesktopNavigationSummary";
import { emptySourceSummary } from "../../api/navDashboard";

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
vi.mock("../../api/auth", () => ({ authFetch: fixture.request }));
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
        section.previews.map((item) => <p key={item.id}>{item.title}</p>),
      )}
    </>
  );
}
beforeEach(() => {
  vi.clearAllMocks();
  fixture.cache = new ClientReadCache(createMemoryCacheStorage());
  fixture.cache.setScope("a");
  fixture.queries = createClientReadQueryClient(fixture.cache);
  fixture.shares.mockResolvedValue(false);
  fixture.catalog.mockResolvedValue(local());
  fixture.request.mockImplementation(async (path: string) =>
    Response.json(path.includes("/continue?") ? { items: [] } : remote()),
  );
});
afterEach(() => {
  cleanup();
  fixture.queries.dispose();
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

it("keeps a device-only fallback on temporary remote failure but never revives a denied summary", async () => {
  fixture.request.mockRejectedValue(new TypeError("offline"));
  render(<View />);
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
    fixture.cache.setScope("b");
    fixture.cache.setScope("a");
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
    if (path.includes("/continue?")) return Response.json({ items: [] });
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
    return Response.json(summary);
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
    .filter((query) => query.queryKey[0] === "client-read-model")
    .map((query) => query.state.data);
  expect(JSON.stringify(backendSnapshots)).not.toContain("Device mirror");
});
