import { describe, expect, it } from "vitest";

describe("web Vitest browser primitives setup", () => {
  it("provides a complete localStorage implementation in node tests", () => {
    expect(typeof globalThis.localStorage?.getItem).toBe("function");
    expect(typeof globalThis.localStorage?.setItem).toBe("function");
    expect(typeof globalThis.localStorage?.removeItem).toBe("function");
    expect(typeof globalThis.localStorage?.clear).toBe("function");
  });

  it("provides Web Locks consistently across supported Node versions", async () => {
    const result = await navigator.locks.request("setup-test", (lock) => {
      if (!lock) throw new Error("Expected the test lock to be available");
      return { name: lock.name, mode: lock.mode };
    });

    expect(result).toEqual({ name: "setup-test", mode: "exclusive" });
  });
});
