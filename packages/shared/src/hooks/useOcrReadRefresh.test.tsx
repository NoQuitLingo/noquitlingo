// @vitest-environment jsdom
import * as React from "react";
import { act, create, type ReactTestRenderer } from "react-test-renderer";
import { afterEach, expect, it } from "vitest";
import { focusManager, onlineManager } from "@tanstack/react-query";
import { ClientReadCache } from "../clientCache/clientReadCache";
import { createMemoryCacheStorage } from "../clientCache/memoryStorage";
import { useOcrReadRefresh } from "./useOcrReadRefresh";

(
  globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }
).IS_REACT_ACT_ENVIRONMENT = true;
let tree: ReactTestRenderer | undefined;
let version = 0;
const cache = new ClientReadCache(createMemoryCacheStorage());
function Probe({ enabled = true }: { enabled?: boolean }) {
  version = useOcrReadRefresh(cache, "comic:book:0:revision", enabled).version;
  return null;
}
afterEach(async () => {
  await act(async () => tree?.unmount());
  tree = undefined;
  cache.setScope(null);
  focusManager.setFocused(true);
  onlineManager.setOnline(true);
});
it("refreshes OCR mutations and a coalesced foreground/reconnect, not progress", async () => {
  cache.setScope("alice");
  await act(async () => {
    tree = create(<Probe />);
  });
  await act(async () => {
    await cache.invalidate(["statistics"]);
  });
  expect(version).toBe(0);
  await act(async () => {
    await cache.invalidate(["ocr-result"]);
  });
  expect(version).toBe(1);
  await act(async () => {
    focusManager.setFocused(false);
    onlineManager.setOnline(false);
  });
  await act(async () => {
    await cache.invalidate(["ocr-result"]);
  });
  expect(version).toBe(1);
  await act(async () => {
    focusManager.setFocused(true);
    onlineManager.setOnline(true);
  });
  expect(version).toBe(2);
});
it.each(["denial", "account-aba", "disabled"])(
  "does not restart an ineligible %s observer",
  async (kind) => {
    cache.setScope("alice");
    await act(async () => {
      tree = create(<Probe enabled={kind !== "disabled"} />);
    });
    await act(async () => {
      if (kind === "denial")
        await cache.invalidateScope("alice", ["ocr-result"], "forbidden");
      if (kind === "account-aba") {
        cache.setScope("bob");
        cache.setScope("alice");
      }
      focusManager.setFocused(false);
      focusManager.setFocused(true);
      await cache.invalidate(["ocr-result"]);
    });
    expect(version).toBe(0);
  },
);
