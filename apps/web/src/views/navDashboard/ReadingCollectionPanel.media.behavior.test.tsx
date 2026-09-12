import { webcrypto } from "node:crypto";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import {
  createMediaDescriptor,
  MediaReadCache,
} from "@lumoralingo/shared/client-cache";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ReadingCollectionPanel } from "./ReadingCollectionPanel";

const fixture = vi.hoisted(() => ({
  cache: undefined as MediaReadCache | undefined,
  read: vi.fn<MediaReadCache["read"]>(),
  getLibrary: vi.fn(),
}));
vi.mock("../../lib/webClientCache", () => ({
  getWebMediaCache: () => fixture.cache!,
}));
vi.mock("../../utils/backendEndpoint", () => ({
  resolveBackendOrigin: () => "https://backend.test",
  resolveApiUrl: (path: string) => new URL(path, "https://backend.test").href,
}));
vi.mock("@lumoralingo/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@lumoralingo/api")>();
  return {
    ...actual,
    sourcesApi: {
      ...actual.sourcesApi,
      getLocalSourceLibrary: fixture.getLibrary,
    },
  };
});
vi.mock("../../api/navDashboard", () => ({
  getEpubUnitsWithStatus: vi.fn(),
}));

const cover = (id: number) =>
  `https://backend.test/api/content/asset?source_id=epub%3Abook-${id}&path=cover.png`;
const page = (offset: number) => ({
  sources: [
    {
      source_id: "builtin:reading:local",
      items: [1, 2].map((index) => {
        const id = offset + index;
        return {
          item_db_id: id,
          item_id: `book-${id}`,
          title: `Book ${id}`,
          item_type: "book",
          source_format: "epub",
          index_status: "indexed",
          thumbnail_url: cover(id),
          mode_capabilities: { reading: "native" },
        };
      }),
      items_offset: offset,
      has_more_items: offset === 0,
    },
  ],
});
const intersections = new Map<Element, () => void>();

beforeEach(() => {
  vi.stubGlobal("crypto", webcrypto);
  vi.stubGlobal(
    "IntersectionObserver",
    class {
      targets = new Set<Element>();
      constructor(private callback: IntersectionObserverCallback) {}
      observe(target: Element) {
        this.targets.add(target);
        intersections.set(target, () =>
          this.callback(
            [{ target, isIntersecting: true } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver,
          ),
        );
      }
      disconnect() {
        for (const target of this.targets) intersections.delete(target);
      }
    },
  );
  fixture.cache = new MediaReadCache({} as never);
  fixture.cache.setScope("alice");
  fixture.cache.read = fixture.read;
  fixture.read.mockReset().mockImplementation(async (resource) => ({
    file: {
      uri: `lumoralingo-cover://image/${resource.key}`,
      bytes: 12,
      release: vi.fn(),
    },
    updatedAt: Date.now(),
    source: "disk",
    refreshFailed: false,
  }));
  fixture.getLibrary
    .mockReset()
    .mockImplementation(async ({ itemsOffset }) => page(itemsOffset));
});
afterEach(() => {
  fixture.cache?.dispose();
  intersections.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps already-painted desktop covers unchanged while scrolling admits a warm cover and appends the next page", async () => {
  const warmUri = `lumoralingo-cover://image/${"b".repeat(64)}`;
  fixture
    .cache!.warm.remember(
      createMediaDescriptor(cover(2), "https://backend.test")!,
      "b".repeat(64),
      {
        file: { uri: warmUri, bytes: 12, release: vi.fn() },
        updatedAt: Date.now(),
        source: "disk",
        refreshFailed: false,
      },
    )
    .file!.release();
  const view = render(
    <ReadingCollectionPanel
      collectionTitle="Reading Sources"
      onBack={vi.fn()}
      onNavigateMode={vi.fn()}
      onOpenSource={vi.fn()}
      sourceId={null}
    />,
  );
  const first = (
    await screen.findByRole("button", { name: /Book 1/ })
  ).querySelector("img")!;
  const warm = screen
    .getByRole("button", { name: /Book 2/ })
    .querySelector("img")!;
  await waitFor(() => expect(first).toHaveAttribute("src"));
  expect(warm).toHaveAttribute("src", warmUri);
  for (const image of [first, warm]) {
    Object.defineProperties(image, {
      complete: { configurable: true, value: true },
      naturalWidth: { configurable: true, value: 120 },
    });
    fireEvent.load(image);
    expect(image).toBeVisible();
  }
  expect(fixture.read).toHaveBeenCalledOnce();
  const changes: MutationRecord[] = [];
  const observer = new MutationObserver((records) => changes.push(...records));
  for (const image of [first, warm])
    observer.observe(image, {
      attributes: true,
      attributeFilter: ["src", "style"],
    });
  try {
    const admitWarm = intersections.get(warm)!;
    const loadNext = intersections.get(
      screen.getByTestId("collection-source-grid-pagination"),
    )!;
    await act(async () => {
      admitWarm();
      loadNext();
    });
    expect(
      await screen.findByRole("button", { name: /Book 3/ }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: /Book 1/ }).querySelector("img"),
    ).toBe(first);
    expect(
      screen.getByRole("button", { name: /Book 2/ }).querySelector("img"),
    ).toBe(warm);
    expect(changes).toHaveLength(0);
    expect(first).toBeVisible();
    expect(warm).toBeVisible();
    expect(fixture.read).toHaveBeenCalledOnce();
    expect(fixture.getLibrary).toHaveBeenCalledTimes(2);
    // Newly appended cold covers still wait for their own viewport admission.
    expect(
      screen.getByRole("button", { name: /Book 3/ }).querySelector("img"),
    ).not.toHaveAttribute("src");
  } finally {
    observer.disconnect();
    view.unmount();
  }
});
