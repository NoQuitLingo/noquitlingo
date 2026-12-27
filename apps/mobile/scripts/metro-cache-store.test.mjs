import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";

const require = createRequire(import.meta.url);
const limitMetroCacheStore = require("./metro-cache-store.cjs");
const { getDefaultConfig } = require("expo/metro-config");
const mobileRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

describe("Metro cache file concurrency", () => {
  it("reads a warm module graph without exhausting file descriptors", async () => {
    const root = fs.mkdtempSync(
      path.join(os.tmpdir(), "noquitlingo-metro-cache-test-"),
    );
    const Store = getDefaultConfig(mobileRoot).cacheStores[0].constructor;
    const rawStore = new Store({ root });
    const key = Buffer.from("01020304", "hex");
    const value = { code: "cached transform", dependencies: [] };
    let active = 0;
    let peak = 0;
    const store = limitMetroCacheStore({
      get: async (cacheKey) => {
        active += 1;
        peak = Math.max(peak, active);
        try {
          return await rawStore.get(cacheKey);
        } finally {
          active -= 1;
        }
      },
      set: rawStore.set.bind(rawStore),
      clear: rawStore.clear.bind(rawStore),
    });
    try {
      await store.set(key, value);
      // Windows Node can exhaust its file descriptors at ~8,192 concurrent opens.
      const results = await Promise.allSettled(
        Array.from({ length: 9000 }, () => store.get(key)),
      );
      const failures = results.filter((result) => result.status === "rejected");
      expect(failures.length, failures[0]?.reason?.message).toBe(0);
      expect(peak).toBeLessThanOrEqual(64);
      expect(results.every((result) => result.value?.code === value.code)).toBe(
        true,
      );
      expect(active).toBe(0);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("shares the bound between reads and writes and releases slots after failures", async () => {
    let active = 0;
    let peak = 0;
    const failure = Object.assign(new Error("cache unavailable"), {
      code: "EIO",
    });
    const operation = async (key) => {
      active += 1;
      peak = Math.max(peak, active);
      try {
        await new Promise((resolve) => setImmediate(resolve));
        if (key === "failure") throw failure;
        return key === "missing" ? null : key;
      } finally {
        active -= 1;
      }
    };
    const rawStore = {
      get: vi.fn(operation),
      set: vi.fn(operation),
      clear: vi.fn(),
    };
    const store = limitMetroCacheStore(rawStore);
    const results = await Promise.allSettled(
      Array.from({ length: 200 }, (_, index) =>
        index % 2 === 0
          ? store.get(index === 0 ? "failure" : "missing")
          : store.set(index === 1 ? "failure" : index, { index }),
      ),
    );

    expect(peak).toBeLessThanOrEqual(64);
    expect(peak).toBeGreaterThan(1);
    expect(active).toBe(0);
    expect(results.slice(0, 2)).toEqual([
      { status: "rejected", reason: failure },
      { status: "rejected", reason: failure },
    ]);
    expect(results[2]).toEqual({ status: "fulfilled", value: null });
    expect(results[199]).toEqual({ status: "fulfilled", value: 199 });
    expect(rawStore.get).toHaveBeenCalledTimes(100);
    expect(rawStore.set).toHaveBeenCalledTimes(100);
    expect(rawStore.set).toHaveBeenLastCalledWith(199, { index: 199 });
    await expect(store.get("recovered")).resolves.toBe("recovered");
  });

  it("preserves the cache owner's receiver and clear behavior", async () => {
    const rawStore = {
      get(key) {
        return this.value === key ? this.value : null;
      },
      set(key, value) {
        this.value = value;
      },
      clear() {
        this.value = null;
      },
      value: null,
    };
    const store = limitMetroCacheStore(rawStore);
    await store.set("key", "saved");
    await expect(store.get("saved")).resolves.toBe("saved");
    store.clear();
    await expect(store.get("saved")).resolves.toBeNull();
  });
});
