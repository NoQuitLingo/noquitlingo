import React from "react";
import { Text } from "react-native";
import {
  act,
  cleanupAsync,
  render,
  screen,
  waitFor,
} from "@testing-library/react-native";
import { onlineManager } from "@tanstack/react-query";
import {
  ClientReadCache,
  createMemoryCacheStorage,
} from "@lumoralingo/shared/client-cache";
import { podcastApi } from "@lumoralingo/api";
import { useMobilePodcastPlaylists } from "./useMobilePodcastPlaylists";

let mockCache: ClientReadCache;
let storage: ReturnType<typeof createMemoryCacheStorage>;
jest.mock("../../lib/mobileClientCache", () => ({
  getMobileClientCache: () => mockCache,
}));
jest.mock("../../lib/mmkvStorage", () => ({
  mobileStorageAsync: { getItem: async () => "true" },
}));
jest.mock("../../lib/persistenceScope", () => ({
  resolveScopedPersistenceKey: async () => "scoped",
}));
jest.mock("@lumoralingo/api", () => ({
  podcastApi: { getPlaylists: jest.fn() },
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
beforeEach(() => {
  onlineManager.setOnline(true);
  storage = createMemoryCacheStorage();
  mockCache = new ClientReadCache(storage);
  mockCache.setScope("account-a");
  jest.mocked(podcastApi.getPlaylists).mockReset().mockResolvedValue(list);
});
afterEach(async () => {
  await cleanupAsync();
  mockCache.dispose();
  onlineManager.setOnline(true);
});
it("restores playlists after an offline restart and withdraws them on account change", async () => {
  render(<View />);
  await screen.findByText("Learning mix");
  await waitFor(async () => expect((await storage.usage()).entries).toBe(1));
  await cleanupAsync();
  mockCache.dispose();
  mockCache = new ClientReadCache(storage);
  mockCache.setScope("account-a");
  onlineManager.setOnline(false);
  jest.mocked(podcastApi.getPlaylists).mockClear();
  render(<View />);
  await screen.findByText("Learning mix");
  expect(podcastApi.getPlaylists).not.toHaveBeenCalled();
  act(() => mockCache.setScope("account-b"));
  expect(screen.queryByText("Learning mix")).toBeNull();
  await act(async () => {});
});
it("keeps a restored playlist visible during a failed refresh and updates it after reconnect", async () => {
  render(<View />);
  await screen.findByText("Learning mix");
  jest
    .mocked(podcastApi.getPlaylists)
    .mockRejectedValueOnce(new Error("offline"));
  await act(async () => mockCache.refresh(["podcast-catalog"]));
  await waitFor(() => expect(podcastApi.getPlaylists).toHaveBeenCalledTimes(2));
  expect(screen.getByText("Learning mix")).toBeTruthy();
  jest
    .mocked(podcastApi.getPlaylists)
    .mockResolvedValue([{ ...list[0], name: "Updated mix" }]);
  act(() => onlineManager.setOnline(false));
  act(() => onlineManager.setOnline(true));
  await screen.findByText("Updated mix");
});
it("ignores an updater retained by the previous account", async () => {
  render(<View />);
  await screen.findByText("Learning mix");
  const previousUpdater = model.setPlaylists;
  jest
    .mocked(podcastApi.getPlaylists)
    .mockResolvedValue([{ ...list[0], name: "Account B mix" }]);
  act(() => mockCache.setScope("account-b"));
  await screen.findByText("Account B mix");
  act(() => previousUpdater([]));
  expect(screen.getByText("Account B mix")).toBeTruthy();
});
it("defers playlist network validation until the tab or picker opens", async () => {
  const view = render(<View enabled={false} />);
  expect(podcastApi.getPlaylists).not.toHaveBeenCalled();
  await view.rerenderAsync(<View enabled />);
  await screen.findByText("Learning mix");
  expect(podcastApi.getPlaylists).toHaveBeenCalledTimes(1);
});
it.each([false, true])(
  "restores a hidden playlist before tab entry (offline=%s) without starting a network read",
  async (offline) => {
    render(<View />);
    await screen.findByText("Learning mix");
    await waitFor(async () => expect((await storage.usage()).entries).toBe(1));
    await cleanupAsync();
    mockCache.dispose();
    mockCache = new ClientReadCache(storage);
    mockCache.setScope("account-a");
    onlineManager.setOnline(!offline);
    jest.mocked(podcastApi.getPlaylists).mockClear();
    const view = render(<View enabled={false} />);
    await screen.findByText("Learning mix");
    expect(podcastApi.getPlaylists).not.toHaveBeenCalled();
    view.rerender(<View enabled />);
    expect(screen.getByText("Learning mix")).toBeTruthy();
    expect(model.loading).toBe(false);
    expect(screen.queryByText("loading")).toBeNull();
    await act(async () => {});
  },
);

it("leaves a hidden cache miss silent and loads normally when selected", async () => {
  const view = render(<View enabled={false} />);
  await act(async () => {});
  expect(model.loadFailed).toBe(false);
  expect(model.loading).toBe(false);
  expect(podcastApi.getPlaylists).not.toHaveBeenCalled();
  view.rerender(<View enabled />);
  await screen.findByText("Learning mix");
});

it("withdraws denied playlists without an automatic retry loop", async () => {
  const view = render(<View />);
  await screen.findByText("Learning mix");
  jest.mocked(podcastApi.getPlaylists).mockRejectedValue({ status: 403 });
  await act(async () => mockCache.refresh(["podcast-catalog"]));
  await screen.findByText("empty");
  await view.rerenderAsync(<View enabled={false} />);
  await view.rerenderAsync(<View enabled />);
  act(() => onlineManager.setOnline(false));
  act(() => onlineManager.setOnline(true));
  expect(screen.queryByText("Learning mix")).toBeNull();
  expect(podcastApi.getPlaylists).toHaveBeenCalledTimes(2);
});
