import React from "react";
import { Text } from "react-native";
import {
  act,
  cleanupAsync,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import {
  ClientReadCache,
  createMemoryCacheStorage,
  createCacheScope,
} from "@lumoralingo/shared/client-cache";
import { apiGet, apiPost, podcastApi } from "@lumoralingo/api";
import {
  podcastPlaylistsLocalResource,
  registerPodcastLists,
} from "@lumoralingo/shared/local-data";
import {
  createMobileLocalFixture,
  type MobileLocalFixture,
} from "../../test/localDataFixture";
import { useMobilePodcastPlaylists } from "./useMobilePodcastPlaylists";

let mockCache: ClientReadCache;
let fixture: MobileLocalFixture;
let removeOwner: (() => void) | undefined;
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
jest.mock("@lumoralingo/api", () => ({
  ...jest.requireActual("@lumoralingo/api"),
  apiGet: jest.fn(),
  apiPost: jest.fn(),
  authService: { captureLocalAdmissionGuard: () => () => true },
}));
const list = [
  {
    id: "learning",
    name: "Learning mix",
    created_at: "2026-09-01",
    updated_at: "2026-09-01",
    items: [],
  },
];
let model: ReturnType<typeof useMobilePodcastPlaylists>;
function View({ enabled = true }: { enabled?: boolean }) {
  model = useMobilePodcastPlaylists(enabled);
  return (
    <Text>
      {model.playlists.map((item) => item.name).join(",") ||
        (model.loading ? "loading" : "empty")}
    </Text>
  );
}
function mount(enabled = true) {
  return render(<View enabled={enabled} />, { wrapper: fixture.wrapper });
}
async function prepare() {
  fixture.runtime.setAvailable(true);
  await fixture.runtime.synchronize(podcastPlaylistsLocalResource(), true);
  fixture.runtime.setAvailable(false);
}
const accountA = createCacheScope("https://api.test", "account-a");
const accountB = createCacheScope("https://api.test", "account-b");
async function restart() {
  await cleanupAsync();
  mockCache.dispose();
  mockCache = new ClientReadCache(createMemoryCacheStorage());
  mockCache.setScope(accountA);
  await fixture.reopen(mockCache);
}
beforeEach(async () => {
  mockCache = new ClientReadCache(createMemoryCacheStorage());
  mockCache.setScope(accountA);
  fixture = await createMobileLocalFixture(mockCache);
  jest
    .mocked(apiGet)
    .mockReset()
    .mockResolvedValue(list as never);
  jest.mocked(apiPost).mockReset().mockRejectedValue(new TypeError("offline"));
});
afterEach(async () => {
  await cleanupAsync();
  removeOwner?.();
  removeOwner = undefined;
  fixture.dispose();
  mockCache.dispose();
});
it("restores playlists after an offline restart and withdraws them on account change", async () => {
  await prepare();
  mount();
  await screen.findByText("Learning mix");
  await restart();
  jest.mocked(apiGet).mockClear();
  mount();
  await screen.findByText("Learning mix");
  expect(apiGet).not.toHaveBeenCalled();
  act(() => mockCache.setScope(accountB));
  expect(screen.queryByText("Learning mix")).toBeNull();
  await act(async () => {});
});
it("keeps a restored playlist visible during a failed refresh and updates it after reconnect", async () => {
  await prepare();
  mount();
  await screen.findByText("Learning mix");
  fixture.runtime.setAvailable(true);
  jest.mocked(apiGet).mockRejectedValueOnce(new Error("offline"));
  await act(async () => {
    await model.load(true);
  });
  expect(apiGet).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Learning mix")).toBeTruthy();
  jest
    .mocked(apiGet)
    .mockResolvedValue([{ ...list[0], name: "Updated mix" }] as never);
  await act(async () => {
    await prepare();
  });
  await screen.findByText("Updated mix");
});
it("keeps restoring saved playlists when startup preparation fails first", async () => {
  await prepare();
  await restart();
  let release!: () => void;
  const restoration = new Promise<void>((resolve) => {
    release = resolve;
  });
  const query = fixture.storage.query.bind(fixture.storage);
  jest
    .spyOn(fixture.storage, "query")
    .mockImplementation(async (scope, options) => {
      if (options.collection === "podcast-memberships") await restoration;
      return query(scope, options);
    });
  jest.mocked(apiGet).mockRejectedValue(new TypeError("offline"));
  fixture.runtime.setAvailable(true);
  try {
    mount();
    await waitFor(() =>
      expect(
        fixture.runtime.refreshState(podcastPlaylistsLocalResource().id),
      ).toBe("failed"),
    );
    expect(model.loading).toBe(true);
    expect(model.loadFailed).toBe(false);
    release();
    await screen.findByText("Learning mix");
    expect(model.loadFailed).toBe(false);
  } finally {
    release();
  }
});

it("ignores an updater retained by the previous account", async () => {
  await prepare();
  mount();
  await screen.findByText("Learning mix");
  const previousUpdater = model.setPlaylists;
  await act(async () => {
    mockCache.setScope(accountB);
    await fixture.runtime.context();
  });
  jest
    .mocked(apiGet)
    .mockResolvedValue([{ ...list[0], name: "Account B mix" }] as never);
  await act(async () => {
    await prepare();
  });
  await screen.findByText("Account B mix");
  const query = jest.spyOn(fixture.storage, "query");
  const requests = jest.mocked(apiGet).mock.calls.length;
  await act(async () => {
    previousUpdater([]);
  });
  expect(screen.getByText("Account B mix")).toBeTruthy();
  expect(query).not.toHaveBeenCalled();
  expect(apiGet).toHaveBeenCalledTimes(requests);
});
it("leaves playlist network preparation to the coordinator, not tab or picker enable", async () => {
  const view = mount(false);
  await act(async () => {});
  expect(apiGet).not.toHaveBeenCalled();
  await view.rerenderAsync(<View enabled />);
  expect(apiGet).not.toHaveBeenCalled();
  await act(async () => {
    await prepare();
  });
  await screen.findByText("Learning mix");
  expect(apiGet).toHaveBeenCalledTimes(1);
});
it("observes hidden saved playlists online without refreshing until the tab is active", async () => {
  await prepare();
  await restart();
  fixture.runtime.setAvailable(true);
  jest.mocked(apiGet).mockClear();
  const view = mount(false);
  await screen.findByText("Learning mix");
  expect(apiGet).not.toHaveBeenCalled();
  await view.rerenderAsync(<View enabled />);
  await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(1));
  expect(screen.getByText("Learning mix")).toBeTruthy();
});

it.each([false, true])(
  "restores a hidden playlist before tab entry (offline=%s) without starting a network read",
  async (offline) => {
    await prepare();
    mount();
    await screen.findByText("Learning mix");
    await restart();
    fixture.runtime.setAvailable(!offline);
    // The application coordinator has already prepared this generation.
    if (!offline)
      await fixture.runtime.synchronize(podcastPlaylistsLocalResource());
    jest.mocked(apiGet).mockClear();
    const view = mount(false);
    await screen.findByText("Learning mix");
    expect(apiGet).not.toHaveBeenCalled();
    view.rerender(<View enabled />);
    expect(screen.getByText("Learning mix")).toBeTruthy();
    expect(model.loading).toBe(false);
    expect(screen.queryByText("loading")).toBeNull();
  },
);
it("recovers a hidden unavailable local read offline without waiting for tab selection", async () => {
  await prepare();
  await restart();
  jest.mocked(apiGet).mockClear();
  const query = jest
    .spyOn(fixture.storage, "query")
    .mockRejectedValueOnce(new Error("busy"));
  mount(false);
  await waitFor(() => expect(model.loadFailed).toBe(true));
  await act(async () => {
    await model.load();
  });
  await screen.findByText("Learning mix");
  expect(query).toHaveBeenCalled();
  expect(apiGet).not.toHaveBeenCalled();
});
it("keeps a hidden local miss pending rather than empty and observes coordinator preparation", async () => {
  const view = mount(false);
  await act(async () => {});
  expect(model.loadFailed).toBe(false);
  expect(model.loading).toBe(true);
  expect(screen.queryByText("empty")).toBeNull();
  expect(apiGet).not.toHaveBeenCalled();
  view.rerender(<View enabled />);
  await act(async () => {
    await prepare();
  });
  await screen.findByText("Learning mix");
});
it("does not let a late background acquisition roll back a committed playlist mutation or replay", async () => {
  removeOwner = registerPodcastLists(fixture.runtime);
  let finish!: (items: typeof list) => void;
  jest.mocked(apiGet).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  mount(false);
  await act(async () => {});
  fixture.runtime.setAvailable(true);
  let warming!: Promise<void>;
  act(() => {
    warming = fixture.runtime.synchronize(
      podcastPlaylistsLocalResource(),
      true,
    );
  });
  await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(1));
  fixture.runtime.setAvailable(false);
  await act(async () => {
    await podcastApi.createPlaylist("New mix");
  });
  await screen.findByText("New mix");
  await act(async () => {
    finish(list);
    await expect(warming).rejects.toMatchObject({ code: "conflict" });
  });
  expect(screen.getByText("New mix")).toBeTruthy();
  expect(screen.queryByText("Learning mix")).toBeNull();
  const [operation] = await fixture.storage.operations(accountA, 100);
  expect(operation.command).toBe("podcast.lists");
  jest.mocked(apiPost).mockImplementation(
    async (_path, input) =>
      ({
        operation_id: operation.id,
        playlist: (operation.payload as any).local.playlist,
        deleted: false,
      }) as never,
  );
  fixture.runtime.setAvailable(true);
  await act(async () => {
    await fixture.runtime.flush();
  });
  expect(apiPost).toHaveBeenCalledTimes(1);
  expect(await fixture.storage.operations(accountA, 100)).toEqual([]);
  expect(screen.getByText("New mix")).toBeTruthy();
});
it("fences a held acquisition across an A-to-B-to-A admission change", async () => {
  await prepare();
  mount();
  await screen.findByText("Learning mix");
  let finish!: (items: typeof list) => void;
  jest.mocked(apiGet).mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  fixture.runtime.setAvailable(true);
  const originalContext = await fixture.runtime.context();
  let acquisition!: Promise<void>;
  act(() => {
    acquisition = fixture.runtime.synchronize(
      podcastPlaylistsLocalResource(),
      true,
    );
  });
  await waitFor(() => expect(apiGet).toHaveBeenCalledTimes(2));
  fixture.runtime.setAvailable(false);
  await act(async () => {
    mockCache.setScope(accountB);
    await fixture.runtime.context();
  });
  expect(screen.queryByText("Learning mix")).toBeNull();
  await act(async () => {
    mockCache.setScope(accountA);
    await fixture.runtime.context();
  });
  await screen.findByText("Learning mix");
  await act(async () => {
    finish([{ ...list[0], name: "Obsolete acquisition" }]);
    // The coordinator quietly retires obsolete work; its captured storage
    // authority and transport signal must still fail closed across ABA.
    await acquisition;
    expect(originalContext.signal.aborted).toBe(true);
    await expect(
      originalContext.query({ collection: "podcast-memberships", limit: 1 }),
    ).rejects.toMatchObject({ code: "retired" });
  });
  expect(screen.getByText("Learning mix")).toBeTruthy();
  expect(screen.queryByText("Obsolete acquisition")).toBeNull();
  expect(
    (
      await podcastPlaylistsLocalResource().read(
        await fixture.runtime.context(),
      )
    ).data?.[0].name,
  ).toBe("Learning mix");
});

it("withdraws denied playlists without an automatic retry loop", async () => {
  await prepare();
  const view = mount();
  await screen.findByText("Learning mix");
  await act(async () => {
    await fixture.runtime.restrict(accountA);
  });
  expect(screen.queryByText("Learning mix")).toBeNull();
  await view.rerenderAsync(<View enabled={false} />);
  await view.rerenderAsync(<View enabled />);
  fixture.runtime.setAvailable(false);
  fixture.runtime.setAvailable(true);
  expect(apiGet).toHaveBeenCalledTimes(1);
});
