import { afterEach, describe, expect, it, vi } from "vitest";
import { onlineManager } from "@tanstack/react-query";
import { ClientReadCache, createMemoryCacheStorage } from "../clientCache";
import { bindPageProgressSync } from "./pageProgressSync";
import { createPageProgressStore } from "./pageProgressStore";
import { pageProgressKey, type PageBookmark } from "./pageProgress";

const row: PageBookmark = {
  schema: 1,
  scope: "alice",
  sourceType: "comic",
  sourceId: "comic:book:0",
  revision: `sha256:${"a".repeat(64)}`,
  pageCount: 10,
  pageIndex: 5,
  completed: false,
  pending: true,
  baseVersion: "1".padStart(64, "0"),
  writeId: "offline-write",
};
const stops: (() => void)[] = [];
afterEach(() => {
  stops.splice(0).forEach((stop) => stop());
  onlineManager.setOnline(true);
});
function fixture() {
  const disk = new Map([[pageProgressKey(row), JSON.stringify(row)]]);
  const store = createPageProgressStore({
    getItem: (key) => disk.get(key) ?? null,
    setItem: (key, value) => {
      disk.set(key, value);
    },
    keys: () => [...disk.keys()],
  });
  const cache = new ClientReadCache(createMemoryCacheStorage());
  stops.push(() => cache.dispose());
  let page = 0,
    version = 1;
  const request = vi.fn(async (_path: string, init?: RequestInit) => {
    if (!onlineManager.isOnline()) throw new TypeError("offline");
    if (init?.method === "POST") {
      page = JSON.parse(init.body as string).anchor.index;
      version++;
    }
    return Response.json({
      source_id: row.sourceId,
      source_type: row.sourceType,
      document_revision: row.revision,
      anchor: { kind: "page", index: page },
      progress_version: String(version).padStart(64, "0"),
      is_completed: false,
    });
  });
  return { disk, store, cache, request };
}
describe("background bookmark sync", () => {
  it("drains the admitted account without opening a reader, retains bookmarks across cache clearing", async () => {
    const { disk, store, cache, request } = fixture();
    cache.setScope("bob");
    stops.push(bindPageProgressSync(cache, store, request));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(request).not.toHaveBeenCalled();
    cache.setScope("alice");
    await vi.waitFor(() =>
      expect(JSON.parse(disk.get(pageProgressKey(row))!).pending).toBe(false),
    );
    await cache.invalidate(["visual-content"]);
    expect(JSON.parse(disk.get(pageProgressKey(row))!).pageIndex).toBe(5);
  });
  it("retries on reconnect without polling or removing pending records", async () => {
    const { disk, store, cache, request } = fixture();
    onlineManager.setOnline(false);
    cache.setScope("alice");
    stops.push(bindPageProgressSync(cache, store, request));
    await vi.waitFor(() => expect(request).toHaveBeenCalledOnce());
    expect(JSON.parse(disk.get(pageProgressKey(row))!).pending).toBe(true);
    onlineManager.setOnline(true);
    await vi.waitFor(() =>
      expect(JSON.parse(disk.get(pageProgressKey(row))!).pending).toBe(false),
    );
    expect(
      request.mock.calls.filter(([, init]) => init?.method === "POST"),
    ).toHaveLength(1);
  });
});
